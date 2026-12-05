/**
 * Distributed-Safe Subscription Reconciliation Background Job Service
 * Detects discrepancies between Razorpay gateway state and MongoDB UserSubscription records:
 *  - Pending subscriptions remaining unresolved beyond threshold
 *  - Active subscriptions whose nextBillingAt or endDate has passed
 *  - Stale subscriptions requiring periodic synchronization
 *
 * Step 7 Hardening Safeguards:
 *  - MongoDB DistributedLock with lease expiry, lease renewal, and monotonic fencing tokens
 *  - Bounded batch processing (prevents unbounded scans and excessive gateway calls)
 *  - Timeout & 429/5xx resilient Razorpay GET calls via executeRazorpayRead
 *  - Never cancels or downgrades a subscription if Razorpay API or MongoDB fails
 *  - Individual record errors are isolated so unaffected records proceed cleanly
 */

import { getRazorpayInstance, formatRazorpayError } from '../config/razorpay.config.js';
import { getOrCreateDailyQuota } from './downloadEntitlement.service.js';
import { runWithOptionalTransaction } from './razorpayVerification.service.js';
import {
  acquireDistributedLock,
  renewDistributedLock,
  verifyLockOwnership,
  releaseDistributedLock,
} from './distributedLock.service.js';
import { executeRazorpayRead } from './razorpayResilience.service.js';
import UserSubscription from '../models/UserSubscription.model.js';
import PaymentTransaction from '../models/PaymentTransaction.model.js';
import logger from '../utils/logger.js';

export const RECONCILIATION_LOCK_NAME = 'subscription_reconciliation';
export const SYNTHETIC_TEST_SUBSCRIPTION_REGEX =
  /^sub_(mock|s5|s6|s7|s8|fence|iso|drift|authonly|notx|zeropaid|newlegit|paid|test|fix)/i;
let isLocalWorkerRunning = false;

/**
 * Checks whether the current process believes a reconciliation sweep is active.
 */
export function isSubscriptionReconciliationRunning() {
  return isLocalWorkerRunning;
}

/**
 * Reconciles stale, overdue, or unresolved Razorpay subscriptions against Razorpay API.
 * Coordinates safely across multiple Render instances/workers via MongoDB DistributedLock.
 *
 * @param {object} [options]
 * @param {object} [options.razorpayClient] Optional Razorpay SDK override for deterministic testing
 * @param {Date|string|number} [options.now] Optional clock override
 * @param {number} [options.stalePendingMinutes=10] Minimum age of pending subscriptions before checking gateway
 * @param {number} [options.batchSize=50] Maximum subscriptions processed per sweep (capped at 100)
 * @param {number} [options.leaseMs=60000] Distributed lock lease duration in milliseconds
 * @param {string} [options.ownerToken] Optional explicit lock owner identifier
 * @param {number} [options.timeoutMs] Gateway request timeout override
 * @param {number} [options.maxRetries] Gateway retry count override
 */
export async function runSubscriptionReconciliation(options = {}) {
  const now = options.now ? new Date(options.now) : new Date();
  const leaseMs = Math.max(200, Number(options.leaseMs) || 60 * 1000);

  // 1. Acquire MongoDB DistributedLock (prevents overlapping sweeps across workers/instances)
  const lock = await acquireDistributedLock(RECONCILIATION_LOCK_NAME, {
    ownerToken: options.ownerToken,
    leaseMs,
    now,
  });

  if (!lock.acquired) {
    logger.warn(`[SubscriptionReconcile] Skipping sweep: ${lock.reason}`);
    return {
      skipped: true,
      reason: lock.dbError ? lock.reason : 'RECONCILIATION_ALREADY_RUNNING',
      dbError: Boolean(lock.dbError),
      scanned: 0,
      updated: 0,
      errors: 0,
    };
  }

  isLocalWorkerRunning = true;
  const stats = {
    skipped: false,
    fencedAbort: false,
    fenceToken: lock.fenceToken,
    scanned: 0,
    updated: 0,
    unchanged: 0,
    errors: 0,
    details: [],
  };

  try {
    const stalePendingMinutes = options.stalePendingMinutes ?? 10;
    const batchSize = Math.min(100, Math.max(1, Number(options.batchSize) || 50));

    const stalePendingCutoff = new Date(now.getTime() - stalePendingMinutes * 60 * 1000);
    const staleSyncCutoff = new Date(now.getTime() - 60 * 60 * 1000);

    let razorpayClient;
    try {
      razorpayClient = options.razorpayClient || getRazorpayInstance();
    } catch (configErr) {
      logger.warn(`[SubscriptionReconcile] Gateway unavailable: ${configErr.message}`);
      return {
        skipped: true,
        reason: 'RAZORPAY_NOT_CONFIGURED',
        fenceToken: lock.fenceToken,
        scanned: 0,
        updated: 0,
        errors: 0,
      };
    }

    const isCustomMockClient = Boolean(options.razorpayClient);
    const subscriptionIdFilter = { $ne: null };

    if (Array.isArray(options.subscriptionIds) && options.subscriptionIds.length > 0) {
      subscriptionIdFilter.$in = options.subscriptionIds;
    }

    if (isCustomMockClient && options.allowNonSyntheticWithCustomClient !== true) {
      // Security & isolation guard: mocked/override gateway clients can never mutate real Razorpay-backed subscriptions
      subscriptionIdFilter.$regex = SYNTHETIC_TEST_SUBSCRIPTION_REGEX;
    }

    const candidates = await UserSubscription.find({
      paymentProvider: 'razorpay',
      razorpaySubscriptionId: subscriptionIdFilter,
      $or: [
        { status: 'pending', createdAt: { $lte: stalePendingCutoff } },
        { status: 'active', nextBillingAt: { $ne: null, $lte: now } },
        { status: 'active', endDate: { $ne: null, $lte: now } },
        // Proactively inspect active Razorpay subscriptions lacking payment or active subStatus evidence
        {
          status: 'active',
          $or: [
            { lastPaymentId: null },
            { lastPaymentId: '' },
            { subscriptionStatus: { $in: ['created', 'authenticated', 'pending', 'halted', 'cancelled', 'completed', 'expired'] } },
          ],
        },
        {
          status: { $in: ['active', 'pending'] },
          $or: [{ lastReconciledAt: null }, { lastReconciledAt: { $lte: staleSyncCutoff } }],
        },
      ],
    })
      .sort({ lastReconciledAt: 1, createdAt: 1 })
      .limit(batchSize)
      .lean();

    for (let idx = 0; idx < candidates.length; idx++) {
      const candidate = candidates[idx];

      // Renew distributed lease periodically or verify fencing ownership before processing
      if (idx > 0 && idx % 5 === 0) {
        const renewal = await renewDistributedLock(lock, { leaseMs });
        if (!renewal.renewed) {
          logger.error(
            `[SubscriptionReconcile] Lost distributed lock lease (fence=${lock.fenceToken}); aborting sweep safely.`
          );
          stats.fencedAbort = true;
          break;
        }
      } else if (options.verifyFencePerItem) {
        const stillOwned = await verifyLockOwnership(lock);
        if (!stillOwned) {
          logger.error(
            `[SubscriptionReconcile] Fencing check failed (fence=${lock.fenceToken}); aborting stale worker.`
          );
          stats.fencedAbort = true;
          break;
        }
      }

      stats.scanned++;
      const subId = candidate.razorpaySubscriptionId;

      let rzpSub;
      try {
        rzpSub = await executeRazorpayRead(
          () => razorpayClient.subscriptions.fetch(subId),
          {
            timeoutMs: options.timeoutMs,
            maxRetries: options.maxRetries ?? 1,
            baseDelayMs: options.retryDelayMs ?? 150,
            operationName: `Razorpay subscriptions.fetch(${subId})`,
          }
        );
      } catch (gatewayErr) {
        // CRITICAL: Never cancel, expire, or downgrade locally if Razorpay API fails or is unreachable
        stats.errors++;
        logger.warn(
          `[SubscriptionReconcile] Gateway fetch failed for ${subId}; preserving existing state (${formatRazorpayError(gatewayErr)})`
        );
        stats.details.push({
          subscriptionId: subId,
          outcome: 'gateway_error_preserved',
        });
        continue;
      }

      if (!rzpSub || !rzpSub.status) {
        stats.errors++;
        continue;
      }

      const gatewayStatus = String(rzpSub.status).toLowerCase();

      try {
        // Re-check fencing immediately before applying DB write
        const ownedBeforeWrite = await verifyLockOwnership(lock);
        if (!ownedBeforeWrite) {
          stats.fencedAbort = true;
          break;
        }

        const reconcileResult = await runWithOptionalTransaction(async (session) => {
          const subDoc = await UserSubscription.findById(candidate._id).session(session);
          if (!subDoc) return { changed: false };

          const prevStatus = subDoc.status;
          const prevRzpStatus = subDoc.subscriptionStatus;
          const prevEnd = subDoc.endDate ? subDoc.endDate.getTime() : null;

          const hasCapturedTx = Boolean(
            await PaymentTransaction.exists({
              status: 'captured',
              $or: [{ subscription: subDoc._id }, { providerSubscriptionId: subId }],
            }).session(session)
          );
          const hasPaymentEvidence = Boolean(subDoc.lastPaymentId || subDoc.paymentId) && hasCapturedTx;
          const gatewayPaidCount =
            rzpSub.paid_count !== undefined && rzpSub.paid_count !== null
              ? Number(rzpSub.paid_count)
              : null;

          switch (gatewayStatus) {
            case 'active': {
              // Reject unpaid activation even if status says 'active' when gateway confirms 0 payments and no captured tx
              if (gatewayPaidCount === 0 && !hasCapturedTx) {
                logger.warn(
                  `[SubscriptionReconcile] Gateway reported 'active' with paid_count=0 and no captured tx for ${subId}; holding in pending.`
                );
                subDoc.status = 'pending';
                subDoc.subscriptionStatus = 'authenticated';
                subDoc.autoRenew = false;
                subDoc.lastFailureReason =
                  'Reconciliation withheld paid activation: gateway paid_count=0 and no captured payment.';
                break;
              }

              const periodStart = rzpSub.current_start
                ? new Date(rzpSub.current_start * 1000)
                : subDoc.currentPeriodStart || subDoc.startDate || now;
              const periodEnd = rzpSub.current_end
                ? new Date(rzpSub.current_end * 1000)
                : subDoc.currentPeriodEnd || subDoc.endDate;
              const chargeAt = rzpSub.charge_at ? new Date(rzpSub.charge_at * 1000) : periodEnd;

              if (periodEnd && periodEnd < now) {
                subDoc.status = subDoc.cancelAtCycleEnd ? 'cancelled' : 'expired';
                subDoc.subscriptionStatus = subDoc.cancelAtCycleEnd ? 'cancelled' : 'expired';
                subDoc.autoRenew = false;
                subDoc.effectiveExpiryDate = periodEnd;
                if (subDoc.cancelAtCycleEnd && !subDoc.cancelledAt) {
                  subDoc.cancelledAt = periodEnd;
                }
                subDoc.endDate = periodEnd;
                subDoc.nextBillingAt = null;
              } else {
                subDoc.status = 'active';
                subDoc.subscriptionStatus = 'active';
                subDoc.autoRenew = !subDoc.cancelAtCycleEnd;
                subDoc.activatedAt = subDoc.activatedAt || now;
                subDoc.currentPeriodStart = periodStart;
                if (periodEnd) {
                  subDoc.currentPeriodEnd = periodEnd;
                  subDoc.endDate = periodEnd;
                  subDoc.effectiveExpiryDate = periodEnd;
                }
                subDoc.nextBillingAt = subDoc.cancelAtCycleEnd ? null : chargeAt;
              }
              break;
            }

            case 'created':
            case 'authenticated': {
              if (subDoc.status === 'pending') {
                subDoc.subscriptionStatus = gatewayStatus;
              } else if (subDoc.status === 'active' && (gatewayPaidCount === 0 || gatewayPaidCount === null) && !hasPaymentEvidence) {
                // CRITICAL DRIFT FIX: Local active subscription has never been paid or activated on Razorpay
                logger.warn(
                  `[SubscriptionReconcile] Corrected local-active vs gateway-${gatewayStatus} drift for ${subId} (paid_count=${gatewayPaidCount}, hasCapturedTx=${hasCapturedTx}).`
                );
                subDoc.status = 'pending';
                subDoc.subscriptionStatus = gatewayStatus;
                subDoc.autoRenew = false;
                subDoc.lastPaymentId = null;
                subDoc.lastFailureReason = `Reconciliation drift corrected: gateway status is '${gatewayStatus}' (paid_count=${gatewayPaidCount ?? 0}) with no captured payment.`;
                subDoc.metadata = {
                  ...(subDoc.metadata || {}),
                  reconciliationDrift: {
                    detectedAt: now.toISOString(),
                    previousLocalStatus: prevStatus,
                    previousLocalSubStatus: prevRzpStatus,
                    gatewayStatus,
                    gatewayPaidCount: gatewayPaidCount ?? 0,
                    hasCapturedTransaction: hasCapturedTx,
                  },
                };
              }
              break;
            }

            case 'pending': {
              subDoc.status = 'pending';
              subDoc.subscriptionStatus = 'pending';
              break;
            }

            case 'halted': {
              subDoc.status = 'expired';
              subDoc.subscriptionStatus = 'halted';
              subDoc.autoRenew = false;
              subDoc.haltedAt = subDoc.haltedAt || now;
              subDoc.effectiveExpiryDate = subDoc.haltedAt;
              subDoc.nextBillingAt = null;
              break;
            }

            case 'cancelled': {
              const endedAt = rzpSub.ended_at
                ? new Date(rzpSub.ended_at * 1000)
                : subDoc.cancelledAt || now;
              subDoc.status = 'cancelled';
              subDoc.subscriptionStatus = 'cancelled';
              subDoc.autoRenew = false;
              subDoc.cancelledAt = endedAt;
              subDoc.cancellationRequestedAt = subDoc.cancellationRequestedAt || endedAt;
              subDoc.effectiveExpiryDate = endedAt;
              subDoc.endDate = endedAt;
              subDoc.nextBillingAt = null;
              break;
            }

            case 'completed': {
              const endedAt = rzpSub.ended_at
                ? new Date(rzpSub.ended_at * 1000)
                : subDoc.completedAt || now;
              subDoc.status = 'expired';
              subDoc.subscriptionStatus = 'completed';
              subDoc.autoRenew = false;
              subDoc.completedAt = endedAt;
              subDoc.effectiveExpiryDate = endedAt;
              subDoc.endDate = endedAt;
              subDoc.nextBillingAt = null;
              break;
            }

            case 'expired': {
              const endedAt = rzpSub.ended_at ? new Date(rzpSub.ended_at * 1000) : now;
              subDoc.status = 'expired';
              subDoc.subscriptionStatus = 'expired';
              subDoc.autoRenew = false;
              subDoc.effectiveExpiryDate = endedAt;
              subDoc.endDate = endedAt;
              subDoc.nextBillingAt = null;
              break;
            }
          }

          subDoc.lastReconciledAt = now;
          const newEnd = subDoc.endDate ? subDoc.endDate.getTime() : null;
          const changed =
            prevStatus !== subDoc.status ||
            prevRzpStatus !== subDoc.subscriptionStatus ||
            prevEnd !== newEnd;

          await subDoc.save({ session: session || undefined });
          return {
            changed,
            userId: subDoc.user,
            finalStatus: subDoc.status,
            finalSubscriptionStatus: subDoc.subscriptionStatus,
          };
        });

        if (reconcileResult.changed && reconcileResult.userId) {
          await getOrCreateDailyQuota(reconcileResult.userId, now);
          stats.updated++;
          stats.details.push({
            subscriptionId: subId,
            outcome: 'reconciled',
            status: reconcileResult.finalStatus,
            subscriptionStatus: reconcileResult.finalSubscriptionStatus,
          });
        } else {
          stats.unchanged++;
          stats.details.push({
            subscriptionId: subId,
            outcome: 'unchanged',
          });
        }
      } catch (recordErr) {
        // Isolate individual DB/record failures so unaffected candidates still reconcile
        stats.errors++;
        logger.error(
          `[SubscriptionReconcile] Record reconciliation error for ${subId}: ${recordErr.message}`
        );
        stats.details.push({
          subscriptionId: subId,
          outcome: 'record_error',
        });
      }
    }

    if (stats.updated > 0 || stats.errors > 0 || stats.fencedAbort) {
      logger.info(
        `[SubscriptionReconcile] Sweep finished: fence=${lock.fenceToken}, scanned=${stats.scanned}, updated=${stats.updated}, unchanged=${stats.unchanged}, errors=${stats.errors}, fencedAbort=${stats.fencedAbort}`
      );
    }

    return stats;
  } finally {
    isLocalWorkerRunning = false;
    await releaseDistributedLock(lock);
  }
}
