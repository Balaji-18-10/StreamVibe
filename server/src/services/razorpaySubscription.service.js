/**
 * Razorpay Subscription Creation Service
 * Implements secure, authoritative creation of recurring Razorpay subscriptions for StreamVibe users.
 */

import {
  normalizePlan,
  isPaidPlan,
  PAID_PLAN_IDS,
} from '../config/subscriptionPlans.config.js';
import {
  getRazorpayInstance,
  getPublicRazorpayConfig,
  formatRazorpayError,
} from '../config/razorpay.config.js';
import {
  getAuthoritativeBillingDetails,
  getVerifiedRazorpayPlanId,
  isPlaceholderPlanId,
} from './razorpayPlan.service.js';
import {
  getUserDownloadEntitlement,
  getOrCreateDailyQuota,
  filterVerifiedPaidSubscriptions,
} from './downloadEntitlement.service.js';
import { runWithOptionalTransaction } from './razorpayVerification.service.js';
import {
  executeRazorpaySubscriptionCreateSafe,
  executeRazorpaySubscriptionCancelSafe,
} from './razorpayResilience.service.js';
import {
  acquireDistributedLock,
  releaseDistributedLock,
} from './distributedLock.service.js';
import User from '../models/User.model.js';
import UserSubscription from '../models/UserSubscription.model.js';
import PaymentTransaction from '../models/PaymentTransaction.model.js';
import logger from '../utils/logger.js';

/**
 * Creates a secure recurring Razorpay subscription for an authenticated user.
 * 
 * @param {string|import('mongoose').Types.ObjectId} userId 
 * @param {string} planInput 
 * @param {object} [options]
 * @param {string} [options.idempotencyKey]
 * @param {boolean} [options.forceNew=false]
 * @returns {Promise<{
 *   isExisting: boolean,
 *   subscriptionId: string,
 *   plan: string,
 *   planName: string,
 *   amount: number,
 *   currency: string,
 *   billingPeriod: string,
 *   dailyDownloadLimit: number|null,
 *   keyId: string,
 *   status: string
 * }>}
 */
export async function createRazorpaySubscription(userId, planInput, options = {}) {
  // 1. Verify user exists
  if (!userId) {
    const error = new Error('Authentication required: User ID is missing.');
    error.statusCode = 401;
    error.code = 'UNAUTHENTICATED';
    throw error;
  }

  const user = await User.findById(userId).select('_id username email displayName');
  if (!user) {
    const error = new Error('User account not found.');
    error.statusCode = 404;
    error.code = 'USER_NOT_FOUND';
    throw error;
  }

  // 2. Validate requested plan tier
  if (!planInput || typeof planInput !== 'string') {
    const error = new Error('Subscription plan identifier is required.');
    error.statusCode = 400;
    error.code = 'PLAN_REQUIRED';
    throw error;
  }

  const normPlan = normalizePlan(planInput);
  if (!isPaidPlan(normPlan)) {
    const error = new Error(
      `Invalid subscription plan: '${planInput}'. A paid plan tier ('bronze', 'silver', or 'gold') is required. Free tier does not require payment creation.`
    );
    error.statusCode = 400;
    error.code = 'INVALID_PLAN';
    throw error;
  }

  // 3. Resolve authoritative backend billing details (NEVER trust frontend price/currency)
  const billingDetails = getAuthoritativeBillingDetails(normPlan);
  const genuinePlanId = await getVerifiedRazorpayPlanId(normPlan);

  if (!genuinePlanId || isPlaceholderPlanId(genuinePlanId)) {
    const error = new Error(
      `Cannot initiate subscription: No verified Razorpay Plan ID mapped for tier '${normPlan}'.`
    );
    error.statusCode = 400;
    error.code = 'UNVERIFIED_PLAN_ID';
    throw error;
  }

  // 4. Prevent duplicate VERIFIED active paid subscriptions (do not block on unpaid/drift records)
  const currentDate = new Date();
  const candidateActiveSubs = await UserSubscription.find({
    user: user._id,
    plan: { $in: PAID_PLAN_IDS },
    status: 'active',
    startDate: { $lte: currentDate },
    $or: [
      { endDate: { $exists: false } },
      { endDate: null },
      { endDate: { $gte: currentDate } },
    ],
  }).lean();

  const verifiedActiveSubs = await filterVerifiedPaidSubscriptions(candidateActiveSubs, currentDate);
  const existingActiveSub = verifiedActiveSubs[0] || null;

  if (existingActiveSub) {
    const activeTierDetails = getAuthoritativeBillingDetails(existingActiveSub.plan);
    const isSamePlan = existingActiveSub.plan === normPlan;
    const error = new Error(
      isSamePlan
        ? `You already have an active ${billingDetails.name} subscription. Renewal occurs automatically at the end of the billing period.`
        : `You already have an active ${activeTierDetails.name} subscription. Please cancel your current subscription first before switching to ${billingDetails.name} to avoid duplicate billing.`
    );
    error.statusCode = 409;
    error.code = isSamePlan ? 'ACTIVE_SUBSCRIPTION_EXISTS' : 'ACTIVE_OTHER_SUBSCRIPTION_EXISTS';
    error.details = {
      currentPlan: existingActiveSub.plan,
      requestedPlan: normPlan,
      startDate: existingActiveSub.startDate,
      endDate: existingActiveSub.endDate,
    };
    throw error;
  }

  // 5. Acquire distributed creation lock per user+plan to serialize concurrent bursts/double-clicks
  const idempotencyKey =
    (options.idempotencyKey && String(options.idempotencyKey).trim()) ||
    `sub_req_${user._id.toString()}_${normPlan}_${Date.now()}`;
  const createLockName = `sub_create_${user._id.toString()}_${normPlan}`;

  let createLock = await acquireDistributedLock(createLockName, { leaseMs: 25000 });
  if (!createLock.acquired && !createLock.dbError) {
    // Wait briefly for in-flight concurrent request to finish persisting idempotencyKey / pending sub
    for (let attempt = 0; attempt < 25; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 60));
      if (options.idempotencyKey) {
        const settledTx = await PaymentTransaction.findOne({
          idempotencyKey: options.idempotencyKey,
          user: user._id,
        });
        if (settledTx && settledTx.providerSubscriptionId) {
          const settledSub = await UserSubscription.findOne({
            user: user._id,
            razorpaySubscriptionId: settledTx.providerSubscriptionId,
          });
          if (settledSub) {
            const publicConfig = getPublicRazorpayConfig();
            return {
              isExisting: true,
              subscriptionId: settledTx.providerSubscriptionId,
              plan: normPlan,
              planName: billingDetails.name,
              amount: billingDetails.amountInPaise,
              currency: billingDetails.currency,
              billingPeriod: billingDetails.billingPeriod,
              dailyDownloadLimit: billingDetails.dailyDownloadLimit,
              keyId: publicConfig.keyId,
              status: settledSub.subscriptionStatus || 'created',
            };
          }
        }
      }
      createLock = await acquireDistributedLock(createLockName, { leaseMs: 25000 });
      if (createLock.acquired || createLock.dbError) break;
    }
  }

  try {
    // Re-check for recent pending subscription or idempotency match under lock
    if (options.idempotencyKey) {
      const existingTx = await PaymentTransaction.findOne({
        idempotencyKey: options.idempotencyKey,
        user: user._id,
      });
      if (existingTx && existingTx.providerSubscriptionId) {
        const existingSub = await UserSubscription.findOne({
          user: user._id,
          razorpaySubscriptionId: existingTx.providerSubscriptionId,
        });
        if (existingSub) {
          logger.info(
            `[RazorpaySubscription] Returning existing subscription ${existingTx.providerSubscriptionId} matched by idempotency key.`
          );
          const publicConfig = getPublicRazorpayConfig();
          return {
            isExisting: true,
            subscriptionId: existingTx.providerSubscriptionId,
            plan: normPlan,
            planName: billingDetails.name,
            amount: billingDetails.amountInPaise,
            currency: billingDetails.currency,
            billingPeriod: billingDetails.billingPeriod,
            dailyDownloadLimit: billingDetails.dailyDownloadLimit,
            keyId: publicConfig.keyId,
            status: existingSub.subscriptionStatus || 'created',
          };
        }
      }
    }

    // Check for recent pending subscription within last 10 minutes (prevents duplicate Razorpay calls on double-clicks)
    if (!options.forceNew) {
      const tenMinutesAgo = new Date(Date.now() - 10 * 60 * 1000);
      const recentPendingSub = await UserSubscription.findOne({
        user: user._id,
        plan: normPlan,
        status: 'pending',
        subscriptionStatus: 'created',
        paymentProvider: 'razorpay',
        razorpayPlanId: genuinePlanId,
        createdAt: { $gte: tenMinutesAgo },
      }).sort({ createdAt: -1 });

      if (recentPendingSub && recentPendingSub.razorpaySubscriptionId) {
        logger.info(
          `[RazorpaySubscription] Reusing recent pending subscription ${recentPendingSub.razorpaySubscriptionId} for user ${user._id} on plan ${normPlan}`
        );
        const publicConfig = getPublicRazorpayConfig();
        return {
          isExisting: true,
          subscriptionId: recentPendingSub.razorpaySubscriptionId,
          plan: normPlan,
          planName: billingDetails.name,
          amount: billingDetails.amountInPaise,
          currency: billingDetails.currency,
          billingPeriod: billingDetails.billingPeriod,
          dailyDownloadLimit: billingDetails.dailyDownloadLimit,
          keyId: publicConfig.keyId,
          status: 'created',
        };
      }
    }

    // 6. Create recurring subscription on Razorpay Subscriptions API with timeout & state recovery
    const razorpay = options.razorpayClient || getRazorpayInstance();
    let rzpSubscription;

    try {
      rzpSubscription = await executeRazorpaySubscriptionCreateSafe(
        razorpay,
        {
          plan_id: genuinePlanId,
          total_count: 120, // 10 years recurring monthly billing cycles
          quantity: 1,
          customer_notify: 1, // Razorpay notifies customer on invoice/renewal
          notes: {
            userId: user._id.toString(),
            username: user.username || '',
            email: user.email || '',
            plan: normPlan,
            planName: billingDetails.name,
            amountInPaise: billingDetails.amountInPaise,
            idempotencyKey,
          },
        },
        idempotencyKey,
        { timeoutMs: options.timeoutMs }
      );

      logger.info(
        `[RazorpaySubscription] Created Razorpay recurring subscription ${rzpSubscription.id} for plan ${normPlan} (user: ${user._id})`
      );
    } catch (gatewayErr) {
      const formattedErr = formatRazorpayError(gatewayErr);
      logger.error(
        `[RazorpaySubscription] Razorpay Subscriptions API rejected subscription creation for ${normPlan}: ${formattedErr}`
      );

      const error = new Error(`Payment gateway failed to create subscription: ${formattedErr}`);
      error.statusCode = gatewayErr?.statusCode || 502;
      error.code = gatewayErr?.code || 'GATEWAY_SUBSCRIPTION_ERROR';
      throw error;
    }

    // 7. Persist subscription record and transaction with rollback protection
    let newSubscription;
    try {
      newSubscription = await UserSubscription.create({
        user: user._id,
        plan: normPlan,
        status: 'pending', // IMPORTANT: pending status, NOT active. Does not grant download quota!
        subscriptionStatus: 'created',
        paymentProvider: 'razorpay',
        razorpayPlanId: genuinePlanId,
        razorpaySubscriptionId: rzpSubscription.id,
        razorpayCustomerId: rzpSubscription.customer_id || null,
        billingInterval: 'monthly',
        billingAmount: billingDetails.amountInPaise,
        currency: billingDetails.currency,
        cancelAtCycleEnd: false,
        metadata: {
          shortUrl: rzpSubscription.short_url || null,
          totalCount: rzpSubscription.total_count || 120,
          customerNotify: rzpSubscription.customer_notify ?? 1,
          idempotencyKey,
        },
      });

      await PaymentTransaction.create({
        user: user._id,
        subscription: newSubscription._id,
        plan: normPlan,
        amount: billingDetails.amountInPaise,
        currency: billingDetails.currency,
        provider: 'razorpay',
        providerSubscriptionId: rzpSubscription.id,
        status: 'created',
        idempotencyKey,
        metadata: {
          subscriptionId: rzpSubscription.id,
          planId: genuinePlanId,
          plan: normPlan,
        },
      });
    } catch (dbErr) {
      logger.error(
        `[RazorpaySubscription] Database persistence failed after subscription ${rzpSubscription.id} created: ${dbErr.message}`
      );

      // Cancel orphan subscription on Razorpay to maintain consistency and prevent ghost billing
      if (typeof razorpay?.subscriptions?.cancel === 'function') {
        try {
          await razorpay.subscriptions.cancel(rzpSubscription.id, false);
          logger.info(
            `[RazorpaySubscription] Cleanly cancelled orphan Razorpay subscription ${rzpSubscription.id}.`
          );
        } catch (cancelErr) {
          logger.error(
            `[RazorpaySubscription] Failed to cancel orphan subscription ${rzpSubscription.id}: ${formatRazorpayError(cancelErr)}`
          );
        }
      }

      const error = new Error('Database error recording subscription. Gateway session was safely aborted.');
      error.statusCode = 500;
      error.code = 'DATABASE_PERSISTENCE_ERROR';
      throw error;
    }

    // 8. Return sanitized checkout payload (NEVER return secret keys)
    const publicConfig = getPublicRazorpayConfig();

    return {
      isExisting: false,
      subscriptionId: rzpSubscription.id,
      plan: normPlan,
      planName: billingDetails.name,
      amount: billingDetails.amountInPaise,
      currency: billingDetails.currency,
      billingPeriod: billingDetails.billingPeriod,
      dailyDownloadLimit: billingDetails.dailyDownloadLimit,
      keyId: publicConfig.keyId,
      status: 'created',
    };
  } finally {
    if (createLock?.acquired) {
      await releaseDistributedLock(createLock).catch(() => {});
    }
  }
}

/**
 * Cancels an authenticated user's Razorpay subscription safely.
 * Enforces user ownership, rejects duplicate cancellation requests, calls Razorpay Subscriptions API
 * before updating local state, and never marks locally cancelled if gateway cancellation fails.
 *
 * @param {string|import('mongoose').Types.ObjectId} userId
 * @param {object} [options]
 * @param {string} [options.subscriptionId] Optional Razorpay subscription ID (sub_*)
 * @param {boolean} [options.cancelAtCycleEnd=true] Cancel at end of paid billing cycle (default true)
 * @param {boolean} [options.immediate=false] Cancel immediately and revoke paid access
 * @param {string} [options.reason] Optional user-provided reason
 * @param {object} [options.razorpayClient] Optional Razorpay SDK mock/override for testing
 */
export async function cancelUserSubscription(userId, options = {}) {
  if (!userId) {
    const err = new Error('Authentication required to cancel subscription.');
    err.statusCode = 401;
    err.code = 'UNAUTHENTICATED';
    throw err;
  }

  const requestedSubId =
    typeof options.subscriptionId === 'string' && options.subscriptionId.trim()
      ? options.subscriptionId.trim()
      : null;

  let subDoc;
  if (requestedSubId) {
    subDoc = await UserSubscription.findOne({
      razorpaySubscriptionId: requestedSubId,
      paymentProvider: 'razorpay',
    });

    if (!subDoc) {
      const err = new Error('Subscription not found.');
      err.statusCode = 404;
      err.code = 'SUBSCRIPTION_NOT_FOUND';
      throw err;
    }

    if (subDoc.user.toString() !== userId.toString()) {
      const err = new Error('Access denied: you cannot cancel another user subscription.');
      err.statusCode = 403;
      err.code = 'SUBSCRIPTION_OWNERSHIP_MISMATCH';
      throw err;
    }
  } else {
    subDoc = await UserSubscription.findOne({
      user: userId,
      paymentProvider: 'razorpay',
      status: { $in: ['active', 'pending'] },
      razorpaySubscriptionId: { $ne: null },
    }).sort({ createdAt: -1 });

    if (!subDoc) {
      const err = new Error('No active or pending recurring subscription found to cancel.');
      err.statusCode = 404;
      err.code = 'NO_CANCELLABLE_SUBSCRIPTION';
      throw err;
    }
  }

  // Reject duplicate cancellations or terminal subscriptions
  if (
    subDoc.status === 'cancelled' ||
    ['cancelled', 'completed', 'halted'].includes(subDoc.subscriptionStatus)
  ) {
    const err = new Error(`Subscription is already '${subDoc.subscriptionStatus}' and cannot be cancelled again.`);
    err.statusCode = 409;
    err.code = 'SUBSCRIPTION_ALREADY_TERMINATED';
    throw err;
  }

  const isImmediate = options.immediate === true || options.cancelAtCycleEnd === false;
  let cancelAtPeriodEndFlag = !isImmediate;

  // Duplicate cycle-end cancellation guard (allow upgrading to immediate cancellation if explicitly requested)
  if (cancelAtPeriodEndFlag && subDoc.cancelAtCycleEnd === true) {
    const err = new Error('Cancellation is already scheduled for the end of the current billing period.');
    err.statusCode = 409;
    err.code = 'CANCELLATION_ALREADY_SCHEDULED';
    throw err;
  }

  // Never-activated ('created'/'authenticated') subscriptions cannot cancel at cycle end on Razorpay
  if (
    subDoc.status === 'pending' &&
    ['created', 'authenticated'].includes(subDoc.subscriptionStatus) &&
    options.cancelAtCycleEnd !== true
  ) {
    cancelAtPeriodEndFlag = false;
  }

  // Invoke Razorpay Subscriptions Cancel API BEFORE modifying local database state (timeout-safe)
  const razorpay = options.razorpayClient || getRazorpayInstance();
  let rzpCancelledSub;

  try {
    rzpCancelledSub = await executeRazorpaySubscriptionCancelSafe(
      razorpay,
      subDoc.razorpaySubscriptionId,
      cancelAtPeriodEndFlag,
      { timeoutMs: options.timeoutMs }
    );
  } catch (gatewayErr) {
    const formatted = formatRazorpayError(gatewayErr);
    logger.error(
      `[RazorpaySubscription] Gateway cancellation failed for ${subDoc.razorpaySubscriptionId}: ${formatted}`
    );
    const err = new Error(`Unable to cancel subscription with payment gateway: ${formatted}`);
    err.statusCode =
      gatewayErr?.statusCode && gatewayErr.statusCode >= 400 && gatewayErr.statusCode < 500
        ? gatewayErr.statusCode
        : gatewayErr?.statusCode === 504
        ? 504
        : 502;
    err.code = gatewayErr?.code || 'GATEWAY_CANCELLATION_FAILED';
    throw err;
  }

  const reasonText =
    typeof options.reason === 'string' && options.reason.trim()
      ? options.reason.trim().slice(0, 300)
      : null;

  const updatedSub = await runWithOptionalTransaction(async (session) => {
    const freshSub = await UserSubscription.findById(subDoc._id).session(session);
    if (!freshSub) {
      const err = new Error('Subscription disappeared during cancellation.');
      err.statusCode = 404;
      throw err;
    }

    const now = new Date();
    const gatewayStatus = String(rzpCancelledSub?.status || '').toLowerCase();
    const cancelledImmediately = !cancelAtPeriodEndFlag || gatewayStatus === 'cancelled';

    freshSub.cancellationRequestedAt = freshSub.cancellationRequestedAt || now;
    freshSub.autoRenew = false;

    if (reasonText) {
      freshSub.metadata = {
        ...(freshSub.metadata || {}),
        cancellationReason: reasonText,
      };
    }

    if (cancelledImmediately) {
      const endedAt = rzpCancelledSub?.ended_at ? new Date(rzpCancelledSub.ended_at * 1000) : now;
      freshSub.status = 'cancelled';
      freshSub.subscriptionStatus = 'cancelled';
      freshSub.cancelAtCycleEnd = false;
      freshSub.cancelledAt = endedAt;
      freshSub.effectiveExpiryDate = endedAt;
      freshSub.endDate = endedAt;
      freshSub.nextBillingAt = null;
    } else {
      // Cancel at billing-period end: keep paid status 'active' until currentPeriodEnd expires
      const cycleEnd = rzpCancelledSub?.current_end
        ? new Date(rzpCancelledSub.current_end * 1000)
        : freshSub.currentPeriodEnd || freshSub.endDate || now;

      freshSub.status = 'active';
      freshSub.subscriptionStatus = 'active';
      freshSub.cancelAtCycleEnd = true;
      freshSub.currentPeriodEnd = cycleEnd;
      freshSub.endDate = cycleEnd;
      freshSub.effectiveExpiryDate = cycleEnd;
      freshSub.nextBillingAt = null;
    }

    await freshSub.save({ session: session || undefined });
    return freshSub;
  });

  // Synchronize quota immediately if cancelled immediately; if scheduled at cycle end, quota stays active until cycleEnd
  await getOrCreateDailyQuota(userId);
  const entitlement = await getUserDownloadEntitlement(userId);
  const billing = getAuthoritativeBillingDetails(updatedSub.plan);

  logger.info(
    `[RazorpaySubscription] Subscription ${updatedSub.razorpaySubscriptionId} cancellation processed (mode=${
      updatedSub.cancelAtCycleEnd ? 'cycle_end' : 'immediate'
    }, status=${updatedSub.status})`
  );

  return {
    subscriptionId: updatedSub.razorpaySubscriptionId,
    plan: updatedSub.plan,
    planName: billing.name,
    status: updatedSub.status,
    subscriptionStatus: updatedSub.subscriptionStatus,
    cancelAtCycleEnd: updatedSub.cancelAtCycleEnd,
    autoRenew: updatedSub.autoRenew,
    cancellationRequestedAt: updatedSub.cancellationRequestedAt,
    cancelledAt: updatedSub.cancelledAt,
    effectiveExpiryDate: updatedSub.effectiveExpiryDate,
    entitlement,
    message: updatedSub.cancelAtCycleEnd
      ? `Subscription will cancel at the end of your current billing period (${updatedSub.effectiveExpiryDate?.toISOString().split('T')[0]}). You retain full ${billing.name} access until then.`
      : 'Subscription cancelled immediately. Your download allowance has transitioned to the Free tier.',
  };
}

/**
 * Retrieves paginated subscription & payment transaction history for the authenticated user.
 * Never exposes API secrets, webhook secrets, or signature hashes.
 *
 * @param {string|import('mongoose').Types.ObjectId} userId
 * @param {object} [query]
 */
export async function getUserSubscriptionHistory(userId, query = {}) {
  const page = Math.max(1, parseInt(query.page, 10) || 1);
  const limit = Math.min(50, Math.max(1, parseInt(query.limit, 10) || 10));
  const skip = (page - 1) * limit;

  const filter = { user: userId };
  if (query.status && query.status !== 'all') {
    filter.status = String(query.status).trim().toLowerCase();
  }

  const [transactions, total, subscriptions] = await Promise.all([
    PaymentTransaction.find(filter)
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .populate({
        path: 'subscription',
        select:
          'plan status subscriptionStatus razorpaySubscriptionId billingInterval currentPeriodStart currentPeriodEnd cancelAtCycleEnd cancelledAt successfulRenewalCount',
      })
      .select(
        'plan amount currency provider providerPaymentId providerSubscriptionId status paymentMethod failureReason failureCode transactionType cycleStart cycleEnd attemptCount paymentTimestamp capturedAt refundedAt createdAt'
      )
      .lean(),
    PaymentTransaction.countDocuments(filter),
    UserSubscription.find({ user: userId, paymentProvider: 'razorpay' })
      .sort({ createdAt: -1 })
      .limit(20)
      .select(
        'plan status subscriptionStatus razorpaySubscriptionId billingInterval billingAmount currency startDate endDate currentPeriodStart currentPeriodEnd nextBillingAt autoRenew cancelAtCycleEnd cancellationRequestedAt cancelledAt effectiveExpiryDate haltedAt completedAt activatedAt successfulRenewalCount renewalAttempts createdAt'
      )
      .lean(),
  ]);

  const enrichedTransactions = transactions.map((tx) => {
    const planDetails = getAuthoritativeBillingDetails(tx.plan);
    return {
      _id: tx._id,
      plan: tx.plan,
      planName: planDetails.name,
      amount: tx.amount,
      amountInRupees: Math.round((tx.amount || 0) / 100),
      currency: tx.currency || 'INR',
      provider: tx.provider,
      paymentId: tx.providerPaymentId || null,
      subscriptionId: tx.providerSubscriptionId || null,
      status: tx.status,
      paymentMethod: tx.paymentMethod || null,
      transactionType: tx.transactionType || 'initial',
      failureReason: tx.failureReason || null,
      failureCode: tx.failureCode || null,
      cycleStart: tx.cycleStart || null,
      cycleEnd: tx.cycleEnd || null,
      attemptCount: tx.attemptCount || 1,
      paymentDate: tx.capturedAt || tx.paymentTimestamp || tx.createdAt,
      createdAt: tx.createdAt,
      subscription: tx.subscription
        ? {
            plan: tx.subscription.plan,
            status: tx.subscription.status,
            subscriptionStatus: tx.subscription.subscriptionStatus,
            cancelAtCycleEnd: Boolean(tx.subscription.cancelAtCycleEnd),
            successfulRenewalCount: tx.subscription.successfulRenewalCount || 0,
          }
        : null,
    };
  });

  const totalPages = Math.max(1, Math.ceil(total / limit));

  return {
    transactions: enrichedTransactions,
    subscriptions,
    pagination: {
      page,
      limit,
      total,
      totalPages,
      hasNext: page < totalPages,
      hasPrev: page > 1,
    },
  };
}
