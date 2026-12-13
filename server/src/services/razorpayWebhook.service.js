/**
 * Razorpay Webhook Processing Service
 * Verifies raw-body X-Razorpay-Signature headers via HMAC-SHA256,
 * prevents duplicate webhook delivery via unique WebhookEvent ledger,
 * enforces out-of-order event precedence, and updates subscription & download entitlements atomically.
 */

import crypto from 'crypto';
import { getRazorpayConfig } from '../config/razorpay.config.js';
import { getAuthoritativeBillingDetails } from './razorpayPlan.service.js';
import { getOrCreateDailyQuota } from './downloadEntitlement.service.js';
import {
  timingSafeHexCompare,
  runWithOptionalTransaction,
  computeDefaultCycleEnd,
  upsertPaymentTransactionRecord,
} from './razorpayVerification.service.js';
import {
  acquireDistributedLock,
  releaseDistributedLock,
} from './distributedLock.service.js';
import UserSubscription from '../models/UserSubscription.model.js';
import WebhookEvent from '../models/WebhookEvent.model.js';
import logger from '../utils/logger.js';

const WEBHOOK_LEASE_MS = 60 * 1000;
const MAX_WEBHOOK_ATTEMPTS = 5;

export const SUPPORTED_SUBSCRIPTION_WEBHOOK_EVENTS = Object.freeze([
  'subscription.authenticated',
  'subscription.activated',
  'subscription.charged',
  'subscription.pending',
  'subscription.halted',
  'subscription.cancelled',
  'subscription.completed',
  'subscription.updated',
  'payment.failed',
]);

/**
 * Computes expected X-Razorpay-Signature HMAC-SHA256 hex digest over raw request body bytes.
 *
 * @param {Buffer|string} rawBody
 * @param {string} webhookSecret
 * @returns {string}
 */
export function computeWebhookHmacSignature(rawBody, webhookSecret) {
  return crypto.createHmac('sha256', webhookSecret).update(rawBody).digest('hex');
}

/**
 * Verifies X-Razorpay-Signature over the exact raw request body BEFORE JSON parsing.
 *
 * @param {Buffer} rawBodyBuffer
 * @param {string} signatureHeader
 */
export function verifyRawWebhookSignature(rawBodyBuffer, signatureHeader) {
  const config = getRazorpayConfig();
  if (!config.webhookSecret) {
    const err = new Error('Razorpay webhook secret is not configured on the server.');
    err.statusCode = 503;
    err.code = 'WEBHOOK_SECRET_NOT_CONFIGURED';
    throw err;
  }

  if (!rawBodyBuffer || (!Buffer.isBuffer(rawBodyBuffer) && typeof rawBodyBuffer !== 'string')) {
    const err = new Error('Raw request body is required for webhook signature verification.');
    err.statusCode = 400;
    err.code = 'MISSING_RAW_BODY';
    throw err;
  }

  if (!signatureHeader || typeof signatureHeader !== 'string' || !signatureHeader.trim()) {
    const err = new Error('Missing X-Razorpay-Signature header.');
    err.statusCode = 401;
    err.code = 'MISSING_WEBHOOK_SIGNATURE';
    throw err;
  }

  const expectedSignature = computeWebhookHmacSignature(rawBodyBuffer, config.webhookSecret);
  if (!timingSafeHexCompare(expectedSignature, signatureHeader)) {
    const err = new Error('Invalid X-Razorpay-Signature header.');
    err.statusCode = 401;
    err.code = 'INVALID_WEBHOOK_SIGNATURE';
    throw err;
  }
}

/**
 * Evaluates whether an incoming webhook event is stale or violates lifecycle precedence.
 *
 * @param {import('mongoose').Document} subDoc
 * @param {string} eventType
 * @param {number} eventCreatedEpoch
 * @returns {{ stale: boolean, reason: string | null }}
 */
export function evaluateWebhookEventOrdering(subDoc, eventType, eventCreatedEpoch) {
  const storedEpoch = Number(subDoc.lastWebhookEventEpoch) || 0;

  // 1. Strict timestamp ordering guard: older event arriving after newer event
  if (eventCreatedEpoch > 0 && storedEpoch > 0 && eventCreatedEpoch < storedEpoch) {
    return {
      stale: true,
      reason: `Event timestamp (${eventCreatedEpoch}) precedes latest applied event (${storedEpoch}).`,
    };
  }

  const currentStatus = subDoc.status;
  const currentRzpStatus = subDoc.subscriptionStatus;

  // 2. Terminal states ('cancelled', 'completed') cannot be resurrected by non-terminal events
  const isTerminal =
    currentStatus === 'cancelled' ||
    currentRzpStatus === 'cancelled' ||
    currentRzpStatus === 'completed';

  if (isTerminal) {
    if (eventType !== currentRzpStatus && eventType !== `subscription.${currentRzpStatus}`) {
      return {
        stale: true,
        reason: `Subscription is already in terminal state '${currentRzpStatus}'. Ignoring '${eventType}'.`,
      };
    }
    return { stale: false, reason: null };
  }

  // 3. 'subscription.authenticated' must never downgrade an already active/pending/halted subscription
  if (
    eventType === 'subscription.authenticated' &&
    (currentStatus === 'active' || ['active', 'pending', 'halted'].includes(currentRzpStatus))
  ) {
    return {
      stale: true,
      reason: `Ignoring out-of-order 'subscription.authenticated' because subscription is already '${currentRzpStatus}'.`,
    };
  }

  return { stale: false, reason: null };
}

/**
 * Maps Razorpay Unix timestamps cleanly into JS Dates with billing cycle fallbacks.
 */
function extractPeriodDates(subEntity, existingSub) {
  const now = new Date();
  const periodStart = subEntity?.current_start
    ? new Date(subEntity.current_start * 1000)
    : existingSub.currentPeriodStart || existingSub.startDate || now;

  let periodEnd = subEntity?.current_end ? new Date(subEntity.current_end * 1000) : null;
  if (!periodEnd) {
    const baseForExtension =
      existingSub.currentPeriodEnd && existingSub.currentPeriodEnd > now
        ? existingSub.currentPeriodEnd
        : periodStart;
    periodEnd = computeDefaultCycleEnd(baseForExtension);
  }

  const nextBilling = subEntity?.charge_at ? new Date(subEntity.charge_at * 1000) : periodEnd;
  return { periodStart, periodEnd, nextBilling };
}

/**
 * Sanitizes an error message before storing it in MongoDB so no secrets ever leak.
 */
function sanitizeWebhookError(message) {
  const config = getRazorpayConfig();
  let safe = String(message || 'Webhook processing error').slice(0, 950);
  if (config.keySecret) safe = safe.split(config.keySecret).join('[REDACTED]');
  if (config.webhookSecret) safe = safe.split(config.webhookSecret).join('[REDACTED]');
  return safe;
}

/**
 * Extracts strictly non-sensitive subscription/payment/invoice fields from a verified
 * webhook payload so failed/expired events can be safely replayed during recovery
 * without storing any credentials or sensitive card/token data.
 */
export function sanitizeEventPayloadForRecovery(eventPayload) {
  const sub = eventPayload?.payload?.subscription?.entity;
  const pay = eventPayload?.payload?.payment?.entity;
  const inv = eventPayload?.payload?.invoice?.entity;

  return {
    event: eventPayload.event,
    created_at: eventPayload.created_at || 0,
    payload: {
      ...(sub
        ? {
            subscription: {
              entity: {
                id: sub.id,
                plan_id: sub.plan_id,
                customer_id: sub.customer_id,
                status: sub.status,
                current_start: sub.current_start,
                current_end: sub.current_end,
                charge_at: sub.charge_at,
                ended_at: sub.ended_at,
              },
            },
          }
        : {}),
      ...(pay
        ? {
            payment: {
              entity: {
                id: pay.id,
                status: pay.status,
                amount: pay.amount,
                currency: pay.currency,
                method: pay.method,
                subscription_id: pay.subscription_id,
                error_code: pay.error_code,
                error_description: pay.error_description,
                created_at: pay.created_at,
              },
            },
          }
        : {}),
      ...(inv
        ? {
            invoice: {
              entity: {
                id: inv.id,
                subscription_id: inv.subscription_id,
                payment_id: inv.payment_id,
              },
            },
          }
        : {}),
    },
  };
}

/**
 * Processes an incoming Razorpay webhook HTTP request end-to-end:
 * 1. Verifies X-Razorpay-Signature on exact raw Buffer BEFORE parsing JSON.
 * 2. Parses JSON payload safely.
 * 3. Deduplicates and atomically claims WebhookEvent with a finite lease via unique index.
 * 4. Runs transactional/atomic state updates with strict out-of-order protection.
 * 5. Synchronizes today's DownloadQuota record immediately on state transitions.
 *
 * @param {Buffer} rawBodyBuffer
 * @param {Record<string, string|string[]|undefined>} headers
 * @param {object} [options]
 */
export async function processRazorpayWebhook(rawBodyBuffer, headers = {}, options = {}) {
  const normalizedHeaders = {};
  for (const [k, v] of Object.entries(headers || {})) {
    normalizedHeaders[k.toLowerCase()] = Array.isArray(v) ? v[0] : v;
  }

  // Step 1: Verify raw-body HMAC signature BEFORE JSON parsing or body mutation
  verifyRawWebhookSignature(rawBodyBuffer, normalizedHeaders['x-razorpay-signature']);

  // Step 2: Parse JSON safely after authenticity is established
  let eventPayload;
  try {
    eventPayload = JSON.parse(
      Buffer.isBuffer(rawBodyBuffer) ? rawBodyBuffer.toString('utf8') : rawBodyBuffer
    );
  } catch {
    const err = new Error('Invalid JSON payload in verified webhook body.');
    err.statusCode = 400;
    err.code = 'INVALID_WEBHOOK_JSON';
    throw err;
  }

  if (!eventPayload || typeof eventPayload !== 'object' || !eventPayload.event) {
    const err = new Error('Webhook payload missing required event type.');
    err.statusCode = 400;
    err.code = 'INVALID_WEBHOOK_PAYLOAD';
    throw err;
  }

  const eventType = String(eventPayload.event).trim();
  const eventCreatedEpoch = Number(eventPayload.created_at) || 0;
  const eventCreatedAt = eventCreatedEpoch > 0 ? new Date(eventCreatedEpoch * 1000) : new Date();

  const subEntity = eventPayload.payload?.subscription?.entity || null;
  const payEntity = eventPayload.payload?.payment?.entity || null;
  const invoiceEntity = eventPayload.payload?.invoice?.entity || null;

  const subscriptionId =
    subEntity?.id || payEntity?.subscription_id || invoiceEntity?.subscription_id || null;
  const paymentId = payEntity?.id || invoiceEntity?.payment_id || null;

  const headerEventId = normalizedHeaders['x-razorpay-event-id'];
  const eventId =
    (typeof headerEventId === 'string' && headerEventId.trim()) ||
    (typeof eventPayload.id === 'string' && eventPayload.id.trim()) ||
    `sha256_${crypto.createHash('sha256').update(rawBodyBuffer).digest('hex')}`;

  const now = new Date();
  const leaseMs = Number(options.leaseMs) || WEBHOOK_LEASE_MS;
  const leaseExpiresAt = new Date(now.getTime() + leaseMs);
  const workerToken =
    options.workerToken || `wh_${process.pid}_${crypto.randomBytes(6).toString('hex')}`;
  const sanitizedEventData = sanitizeEventPayloadForRecovery(eventPayload);

  // Step 3: Atomic claim & deduplication gate via unique index on WebhookEvent.eventId
  let ledgerDoc;
  try {
    ledgerDoc = await WebhookEvent.create({
      eventId,
      provider: 'razorpay',
      eventType,
      subscriptionId,
      paymentId,
      eventCreatedAt,
      eventCreatedEpoch,
      processingStatus: 'processing',
      attempts: 1,
      maxAttempts: MAX_WEBHOOK_ATTEMPTS,
      lockedBy: workerToken,
      leaseExpiresAt,
      lastAttemptAt: now,
      signatureVerified: true,
      sanitizedEventData,
      payloadSummary: {
        event: eventType,
        subscriptionStatus: subEntity?.status || null,
        paymentStatus: payEntity?.status || null,
      },
    });
  } catch (err) {
    if (err?.code === 11000) {
      const existing = await WebhookEvent.findOne({ eventId }).lean();
      if (
        existing &&
        (existing.processingStatus === 'processed' ||
          existing.processingStatus === 'ignored_stale')
      ) {
        logger.info(
          `[RazorpayWebhook] Duplicate event ${eventId} (${eventType}) ignored (status: ${existing.processingStatus}).`
        );
        return {
          received: true,
          duplicate: true,
          eventId,
          eventType,
          processingStatus: existing.processingStatus,
        };
      }

      if (existing?.processingStatus === 'failed' && existing.isPermanentError) {
        logger.warn(
          `[RazorpayWebhook] Ignoring duplicate delivery of permanently failed event ${eventId} (${eventType}).`
        );
        return {
          received: true,
          duplicate: true,
          permanentFailure: true,
          eventId,
          eventType,
          processingStatus: 'failed',
        };
      }

      // Atomic reclaim ONLY if event is retryable, transiently failed under maxAttempts, or orphaned by expired lease
      const reclaimed = await WebhookEvent.findOneAndUpdate(
        {
          eventId,
          $or: [
            { processingStatus: 'retryable' },
            { processingStatus: 'received' },
            {
              processingStatus: 'processing',
              $or: [{ leaseExpiresAt: null }, { leaseExpiresAt: { $lte: now } }],
            },
            {
              processingStatus: 'failed',
              isPermanentError: { $ne: true },
              $expr: { $lt: ['$attempts', '$maxAttempts'] },
            },
          ],
        },
        {
          $set: {
            processingStatus: 'processing',
            lockedBy: workerToken,
            leaseExpiresAt,
            lastAttemptAt: now,
            errorMessage: null,
            sanitizedEventData,
          },
          $inc: { attempts: 1 },
        },
        { returnDocument: 'after' }
      );

      if (!reclaimed) {
        // Another live worker currently holds an active unexpired lease for this eventId
        return {
          received: true,
          duplicate: true,
          inFlight: true,
          eventId,
          eventType,
          processingStatus: existing?.processingStatus || 'processing',
        };
      }
      ledgerDoc = reclaimed;
    } else {
      throw err;
    }
  }

  return executeClaimedWebhookEvent({
    ledgerDoc,
    eventId,
    eventType,
    eventCreatedEpoch,
    eventCreatedAt,
    eventPayload,
    subscriptionId,
    options,
  });
}

/**
 * Executes state transitions for an atomically claimed WebhookEvent document.
 * Shared by both live HTTP webhook handler and background webhook recovery worker.
 */
async function executeClaimedWebhookEvent({
  ledgerDoc,
  eventId,
  eventType,
  eventCreatedEpoch,
  eventCreatedAt,
  eventPayload,
  subscriptionId,
  options = {},
}) {
  const subEntity = eventPayload.payload?.subscription?.entity || null;
  const payEntity = eventPayload.payload?.payment?.entity || null;

  // Step 4: Execute state transition inside optional MongoDB transaction
  try {
    if (!SUPPORTED_SUBSCRIPTION_WEBHOOK_EVENTS.includes(eventType)) {
      await WebhookEvent.findByIdAndUpdate(ledgerDoc._id, {
        $set: {
          processingStatus: 'processed',
          processedAt: new Date(),
          lockedBy: null,
          leaseExpiresAt: null,
          'payloadSummary.note': `Unhandled non-subscription event '${eventType}' acknowledged safely.`,
        },
      });
      return {
        received: true,
        duplicate: false,
        handled: false,
        eventId,
        eventType,
        processingStatus: 'processed',
      };
    }

    if (!subscriptionId) {
      await WebhookEvent.findByIdAndUpdate(ledgerDoc._id, {
        $set: {
          processingStatus: 'processed',
          processedAt: new Date(),
          lockedBy: null,
          leaseExpiresAt: null,
          'payloadSummary.note': 'Subscription ID absent in payload.',
        },
      });
      return {
        received: true,
        duplicate: false,
        handled: false,
        eventId,
        eventType,
        processingStatus: 'processed',
      };
    }

    if (typeof options._beforeTransaction === 'function') {
      await options._beforeTransaction({ eventId, eventType, ledgerDoc });
    }

    const txOutcome = await runWithOptionalTransaction(async (session) => {
      const subDoc = await UserSubscription.findOne({
        razorpaySubscriptionId: subscriptionId,
        paymentProvider: 'razorpay',
      }).session(session);

      if (!subDoc) {
        return {
          found: false,
          ignoredStale: false,
          userId: null,
          finalStatus: null,
          finalSubscriptionStatus: null,
        };
      }

      const authoritativeBilling = getAuthoritativeBillingDetails(subDoc.plan);
      const ordering = evaluateWebhookEventOrdering(subDoc, eventType, eventCreatedEpoch);

      if (ordering.stale) {
        // If a delayed subscription.charged carries an unrecorded captured payment, store audit ledger only
        if (
          eventType === 'subscription.charged' &&
          payEntity?.id &&
          payEntity?.status === 'captured'
        ) {
          await upsertPaymentTransactionRecord({
            userId: subDoc.user,
            subscriptionDoc: subDoc,
            paymentId: payEntity.id,
            subscriptionId,
            plan: subDoc.plan,
            amount: authoritativeBilling.amountInPaise,
            currency: authoritativeBilling.currency,
            status: 'captured',
            paymentMethod: payEntity.method || null,
            signatureVerified: true,
            capturedAt: payEntity.created_at ? new Date(payEntity.created_at * 1000) : new Date(),
            paymentTimestamp: payEntity.created_at ? new Date(payEntity.created_at * 1000) : new Date(),
            metadataPatch: {
              webhookEventId: eventId,
              eventType,
              staleAuditOnly: true,
            },
            session,
          });
        }

        return {
          found: true,
          ignoredStale: true,
          staleReason: ordering.reason,
          userId: subDoc.user,
          finalStatus: subDoc.status,
          finalSubscriptionStatus: subDoc.subscriptionStatus,
        };
      }

      const now = new Date();

      switch (eventType) {
        case 'subscription.authenticated': {
          // Mandate authorized, NOT active/charged yet -> DO NOT activate paid quota
          if (subDoc.status === 'pending') {
            subDoc.subscriptionStatus = 'authenticated';
          }
          if (subEntity?.customer_id && !subDoc.razorpayCustomerId) {
            subDoc.razorpayCustomerId = subEntity.customer_id;
          }
          break;
        }

        case 'subscription.activated': {
          const { periodStart, periodEnd, nextBilling } = extractPeriodDates(subEntity, subDoc);
          subDoc.status = 'active';
          subDoc.subscriptionStatus = 'active';
          subDoc.autoRenew = !subDoc.cancelAtCycleEnd;
          subDoc.activatedAt = subDoc.activatedAt || now;
          subDoc.startDate = subDoc.startDate || periodStart;
          subDoc.currentPeriodStart = periodStart;
          subDoc.currentPeriodEnd = periodEnd;
          subDoc.endDate = periodEnd;
          subDoc.effectiveExpiryDate = periodEnd;
          subDoc.nextBillingAt = subDoc.cancelAtCycleEnd ? null : nextBilling;
          subDoc.lastFailureReason = null;
          if (subEntity?.customer_id) {
            subDoc.razorpayCustomerId = subEntity.customer_id;
          }

          if (payEntity?.id && payEntity?.status === 'captured') {
            subDoc.paymentId = payEntity.id;
            subDoc.lastPaymentId = payEntity.id;
            subDoc.lastSuccessfulPaymentAt = now;
            await upsertPaymentTransactionRecord({
              userId: subDoc.user,
              subscriptionDoc: subDoc,
              paymentId: payEntity.id,
              subscriptionId,
              plan: subDoc.plan,
              amount: authoritativeBilling.amountInPaise,
              currency: authoritativeBilling.currency,
              status: 'captured',
              paymentMethod: payEntity.method || null,
              signatureVerified: true,
              transactionType: 'initial',
              cycleStart: periodStart,
              cycleEnd: periodEnd,
              capturedAt: payEntity.created_at ? new Date(payEntity.created_at * 1000) : now,
              paymentTimestamp: payEntity.created_at ? new Date(payEntity.created_at * 1000) : now,
              metadataPatch: { webhookEventId: eventId, eventType },
              session,
            });
          }
          break;
        }

        case 'subscription.charged': {
          const paymentStatus = payEntity?.status ? String(payEntity.status).toLowerCase() : 'captured';

          // Never activate or renew if attached payment explicitly failed or is non-captured
          if (paymentStatus !== 'captured') {
            if (payEntity?.id) {
              const reason = payEntity.error_description || `Non-captured payment status: ${paymentStatus}`;
              if (subDoc.lastFailedPaymentId !== payEntity.id) {
                subDoc.lastFailedPaymentId = payEntity.id;
                subDoc.lastFailedPaymentAt = now;
                subDoc.lastFailureReason = reason;
                subDoc.renewalAttempts = (subDoc.renewalAttempts || 0) + 1;
              }
              await upsertPaymentTransactionRecord({
                userId: subDoc.user,
                subscriptionDoc: subDoc,
                paymentId: payEntity.id,
                subscriptionId,
                plan: subDoc.plan,
                amount: authoritativeBilling.amountInPaise,
                currency: authoritativeBilling.currency,
                status: paymentStatus === 'failed' ? 'failed' : 'pending',
                paymentMethod: payEntity.method || null,
                signatureVerified: true,
                transactionType: 'retry',
                failureReason: reason,
                failureCode: payEntity.error_code || null,
                paymentTimestamp: payEntity.created_at ? new Date(payEntity.created_at * 1000) : now,
                metadataPatch: { webhookEventId: eventId, eventType },
                session,
              });
            }
            break;
          }

          // Validate payment amount against authoritative plan pricing if provided
          if (
            typeof payEntity?.amount === 'number' &&
            payEntity.amount !== authoritativeBilling.amountInPaise
          ) {
            const amtErr = new Error(
              `Charged webhook amount (${payEntity.amount}) does not match authoritative plan amount (${authoritativeBilling.amountInPaise}).`
            );
            amtErr.statusCode = 400;
            throw amtErr;
          }

          const { periodStart, periodEnd, nextBilling } = extractPeriodDates(subEntity, subDoc);
          const isRetryRecovery =
            subDoc.subscriptionStatus === 'pending' || subDoc.subscriptionStatus === 'halted';
          const isNewCyclePayment =
            Boolean(subDoc.lastPaymentId) && (!payEntity?.id || subDoc.lastPaymentId !== payEntity.id);
          const txType = isRetryRecovery ? 'retry' : isNewCyclePayment ? 'renewal' : 'initial';

          if (payEntity?.id) {
            await upsertPaymentTransactionRecord({
              userId: subDoc.user,
              subscriptionDoc: subDoc,
              paymentId: payEntity.id,
              subscriptionId,
              plan: subDoc.plan,
              amount: authoritativeBilling.amountInPaise,
              currency: authoritativeBilling.currency,
              status: 'captured',
              paymentMethod: payEntity.method || null,
              signatureVerified: true,
              transactionType: txType,
              cycleStart: periodStart,
              cycleEnd: periodEnd,
              capturedAt: payEntity.created_at ? new Date(payEntity.created_at * 1000) : now,
              paymentTimestamp: payEntity.created_at ? new Date(payEntity.created_at * 1000) : now,
              metadataPatch: { webhookEventId: eventId, eventType },
              session,
            });
            subDoc.paymentId = payEntity.id;
            subDoc.lastPaymentId = payEntity.id;
          }

          subDoc.status = 'active';
          subDoc.subscriptionStatus = 'active';
          subDoc.autoRenew = !subDoc.cancelAtCycleEnd;
          subDoc.activatedAt = subDoc.activatedAt || now;
          subDoc.lastSuccessfulPaymentAt = now;
          subDoc.lastFailureReason = null;
          if (txType === 'renewal' || txType === 'retry') {
            subDoc.successfulRenewalCount = (subDoc.successfulRenewalCount || 0) + 1;
          }
          subDoc.startDate = subDoc.startDate || periodStart;
          subDoc.currentPeriodStart = periodStart;
          subDoc.currentPeriodEnd = periodEnd;
          subDoc.endDate = periodEnd;
          subDoc.effectiveExpiryDate = periodEnd;
          subDoc.nextBillingAt = subDoc.cancelAtCycleEnd ? null : nextBilling;
          break;
        }

        case 'subscription.pending': {
          // Renewal charge failed; Razorpay retrying -> suspend paid entitlement immediately
          subDoc.status = 'pending';
          subDoc.subscriptionStatus = 'pending';

          const failReason = payEntity?.error_description || 'Recurring charge failed; awaiting gateway retry';
          subDoc.lastFailureReason = failReason;
          subDoc.lastFailedPaymentAt = now;

          if (payEntity?.id) {
            if (subDoc.lastFailedPaymentId !== payEntity.id) {
              subDoc.lastFailedPaymentId = payEntity.id;
              subDoc.renewalAttempts = (subDoc.renewalAttempts || 0) + 1;
            }
            await upsertPaymentTransactionRecord({
              userId: subDoc.user,
              subscriptionDoc: subDoc,
              paymentId: payEntity.id,
              subscriptionId,
              plan: subDoc.plan,
              amount: authoritativeBilling.amountInPaise,
              currency: authoritativeBilling.currency,
              status: 'failed',
              paymentMethod: payEntity.method || null,
              signatureVerified: true,
              transactionType: 'retry',
              failureReason: failReason,
              failureCode: payEntity.error_code || null,
              paymentTimestamp: payEntity.created_at ? new Date(payEntity.created_at * 1000) : now,
              metadataPatch: { webhookEventId: eventId, eventType },
              session,
            });
          }
          break;
        }

        case 'payment.failed': {
          // Record granular failed payment attempt without granting new billing period
          const failReason = payEntity?.error_description || 'Recurring payment attempt failed';
          subDoc.lastFailureReason = failReason;
          subDoc.lastFailedPaymentAt = now;

          if (payEntity?.id) {
            if (subDoc.lastFailedPaymentId !== payEntity.id) {
              subDoc.lastFailedPaymentId = payEntity.id;
              subDoc.renewalAttempts = (subDoc.renewalAttempts || 0) + 1;
            }
            await upsertPaymentTransactionRecord({
              userId: subDoc.user,
              subscriptionDoc: subDoc,
              paymentId: payEntity.id,
              subscriptionId,
              plan: subDoc.plan,
              amount: authoritativeBilling.amountInPaise,
              currency: authoritativeBilling.currency,
              status: 'failed',
              paymentMethod: payEntity.method || null,
              signatureVerified: true,
              transactionType: 'retry',
              failureReason: failReason,
              failureCode: payEntity.error_code || null,
              paymentTimestamp: payEntity.created_at ? new Date(payEntity.created_at * 1000) : now,
              metadataPatch: { webhookEventId: eventId, eventType },
              session,
            });
          }
          break;
        }

        case 'subscription.halted': {
          // Retries exhausted -> halt and revoke paid entitlement
          subDoc.status = 'expired';
          subDoc.subscriptionStatus = 'halted';
          subDoc.autoRenew = false;
          subDoc.haltedAt = now;
          subDoc.effectiveExpiryDate = now;
          subDoc.nextBillingAt = null;
          const haltReason = payEntity?.error_description || 'Subscription halted after payment retry exhaustion';
          subDoc.lastFailureReason = haltReason;

          if (payEntity?.id) {
            if (subDoc.lastFailedPaymentId !== payEntity.id) {
              subDoc.lastFailedPaymentId = payEntity.id;
              subDoc.lastFailedPaymentAt = now;
            }
            await upsertPaymentTransactionRecord({
              userId: subDoc.user,
              subscriptionDoc: subDoc,
              paymentId: payEntity.id,
              subscriptionId,
              plan: subDoc.plan,
              amount: authoritativeBilling.amountInPaise,
              currency: authoritativeBilling.currency,
              status: 'failed',
              paymentMethod: payEntity.method || null,
              signatureVerified: true,
              transactionType: 'retry',
              failureReason: haltReason,
              failureCode: payEntity.error_code || null,
              paymentTimestamp: payEntity.created_at ? new Date(payEntity.created_at * 1000) : now,
              metadataPatch: { webhookEventId: eventId, eventType },
              session,
            });
          }
          break;
        }

        case 'subscription.cancelled': {
          const cancelledDate = subEntity?.ended_at ? new Date(subEntity.ended_at * 1000) : now;
          subDoc.status = 'cancelled';
          subDoc.subscriptionStatus = 'cancelled';
          subDoc.autoRenew = false;
          subDoc.cancelledAt = cancelledDate;
          subDoc.cancellationRequestedAt = subDoc.cancellationRequestedAt || cancelledDate;
          subDoc.effectiveExpiryDate = cancelledDate;
          subDoc.endDate = cancelledDate;
          subDoc.nextBillingAt = null;
          break;
        }

        case 'subscription.completed': {
          const completedDate = subEntity?.ended_at ? new Date(subEntity.ended_at * 1000) : now;
          subDoc.status = 'expired';
          subDoc.subscriptionStatus = 'completed';
          subDoc.autoRenew = false;
          subDoc.completedAt = completedDate;
          subDoc.effectiveExpiryDate = completedDate;
          subDoc.endDate = completedDate;
          subDoc.nextBillingAt = null;
          break;
        }

        case 'subscription.updated': {
          if (subEntity?.current_end) {
            const updatedEnd = new Date(subEntity.current_end * 1000);
            subDoc.currentPeriodEnd = updatedEnd;
            subDoc.endDate = updatedEnd;
            subDoc.effectiveExpiryDate = updatedEnd;
          }
          if (subEntity?.charge_at) {
            subDoc.nextBillingAt = subDoc.cancelAtCycleEnd
              ? null
              : new Date(subEntity.charge_at * 1000);
          }
          break;
        }
      }

      // Advance monotonic webhook watermark
      subDoc.lastWebhookEventId = eventId;
      subDoc.lastWebhookEventEpoch = Math.max(
        Number(subDoc.lastWebhookEventEpoch) || 0,
        eventCreatedEpoch
      );
      subDoc.lastWebhookEventAt = eventCreatedAt;

      await subDoc.save({ session: session || undefined });

      return {
        found: true,
        ignoredStale: false,
        userId: subDoc.user,
        finalStatus: subDoc.status,
        finalSubscriptionStatus: subDoc.subscriptionStatus,
      };
    });

    // Step 5: Sync user's daily download quota immediately outside the transaction
    if (txOutcome.found && !txOutcome.ignoredStale && txOutcome.userId) {
      await getOrCreateDailyQuota(txOutcome.userId);
    }

    const finalLedgerStatus = txOutcome.ignoredStale ? 'ignored_stale' : 'processed';
    await WebhookEvent.findByIdAndUpdate(ledgerDoc._id, {
      $set: {
        processingStatus: finalLedgerStatus,
        processedAt: new Date(),
        lockedBy: null,
        leaseExpiresAt: null,
        nextRetryAt: null,
        'payloadSummary.subscriptionFound': txOutcome.found,
        'payloadSummary.resultingStatus': txOutcome.finalStatus,
        'payloadSummary.resultingSubscriptionStatus': txOutcome.finalSubscriptionStatus,
        ...(txOutcome.staleReason ? { 'payloadSummary.staleReason': txOutcome.staleReason } : {}),
      },
    });

    logger.info(
      `[RazorpayWebhook] Processed ${eventType} (${eventId}) for ${subscriptionId} -> ${finalLedgerStatus} (sub=${txOutcome.finalStatus}/${txOutcome.finalSubscriptionStatus})`
    );

    return {
      received: true,
      duplicate: false,
      ignoredStale: txOutcome.ignoredStale,
      eventId,
      eventType,
      subscriptionId,
      status: txOutcome.finalStatus,
      subscriptionStatus: txOutcome.finalSubscriptionStatus,
      processingStatus: finalLedgerStatus,
    };
  } catch (err) {
    const safeError = sanitizeWebhookError(err.message);
    const isPermanent = Boolean(err?.statusCode && err.statusCode >= 400 && err.statusCode < 500);
    const attemptsUsed = ledgerDoc.attempts || 1;
    const maxAttempts = ledgerDoc.maxAttempts || MAX_WEBHOOK_ATTEMPTS;
    const nextStatus = isPermanent || attemptsUsed >= maxAttempts ? 'failed' : 'retryable';
    const retryDelayMs = Math.min(5 * 60 * 1000, 15 * 1000 * Math.pow(2, attemptsUsed - 1));

    await WebhookEvent.findByIdAndUpdate(ledgerDoc._id, {
      $set: {
        processingStatus: nextStatus,
        isPermanentError: isPermanent,
        lockedBy: null,
        leaseExpiresAt: null,
        nextRetryAt: nextStatus === 'retryable' ? new Date(Date.now() + retryDelayMs) : null,
        errorMessage: safeError,
      },
    }).catch(() => {});

    logger.error(
      `[RazorpayWebhook] Error processing ${eventType} (${eventId}) -> ${nextStatus}: ${safeError}`
    );
    throw err;
  }
}

/**
 * Safely recovers previously failed ('retryable') or lease-expired ('processing')
 * verified webhook events using a distributed lock and bounded batches.
 *
 * @param {object} [options]
 * @param {number} [options.batchSize=25]
 * @param {Date} [options.now]
 * @param {number} [options.leaseMs=60000]
 */
export async function recoverRetryableWebhookEvents(options = {}) {
  const now = options.now ? new Date(options.now) : new Date();
  const batchSize = Math.min(100, Math.max(1, Number(options.batchSize) || 25));

  const lock = await acquireDistributedLock('webhook_recovery', {
    leaseMs: options.leaseMs || 60 * 1000,
    now,
  });

  if (!lock.acquired) {
    return {
      skipped: true,
      reason: lock.reason || 'LOCK_HELD_BY_OTHER_OWNER',
      scanned: 0,
      recovered: 0,
      failed: 0,
    };
  }

  const stats = {
    skipped: false,
    scanned: 0,
    recovered: 0,
    failed: 0,
  };

  try {
    const candidates = await WebhookEvent.find({
      signatureVerified: true,
      sanitizedEventData: { $ne: null },
      isPermanentError: { $ne: true },
      $expr: { $lt: ['$attempts', '$maxAttempts'] },
      $or: [
        {
          processingStatus: 'retryable',
          $or: [{ nextRetryAt: null }, { nextRetryAt: { $lte: now } }],
        },
        {
          processingStatus: 'processing',
          leaseExpiresAt: { $ne: null, $lte: now },
        },
      ],
    })
      .sort({ lastAttemptAt: 1, createdAt: 1 })
      .limit(batchSize)
      .lean();

    for (const item of candidates) {
      stats.scanned++;
      const claimNow = new Date();
      const workerToken = `wh_recover_${process.pid}_${crypto.randomBytes(4).toString('hex')}`;

      const claimed = await WebhookEvent.findOneAndUpdate(
        {
          _id: item._id,
          processingStatus: { $in: ['retryable', 'processing'] },
        },
        {
          $set: {
            processingStatus: 'processing',
            lockedBy: workerToken,
            leaseExpiresAt: new Date(claimNow.getTime() + WEBHOOK_LEASE_MS),
            lastAttemptAt: claimNow,
            errorMessage: null,
          },
          $inc: { attempts: 1 },
        },
        { returnDocument: 'after' }
      );

      if (!claimed) continue;

      try {
        await executeClaimedWebhookEvent({
          ledgerDoc: claimed,
          eventId: claimed.eventId,
          eventType: claimed.eventType,
          eventCreatedEpoch: claimed.eventCreatedEpoch || 0,
          eventCreatedAt: claimed.eventCreatedAt || claimNow,
          eventPayload: claimed.sanitizedEventData,
          subscriptionId: claimed.subscriptionId,
        });
        stats.recovered++;
      } catch {
        stats.failed++;
      }
    }

    if (stats.recovered > 0 || stats.failed > 0) {
      logger.info(
        `[RazorpayWebhook] Recovery sweep finished: scanned=${stats.scanned}, recovered=${stats.recovered}, failed=${stats.failed}`
      );
    }

    return stats;
  } finally {
    await releaseDistributedLock(lock);
  }
}
