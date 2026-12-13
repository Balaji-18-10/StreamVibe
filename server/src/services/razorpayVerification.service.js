/**
 * Razorpay Checkout Payment Signature Verification Service
 * Implements HMAC-SHA256 verification using official Razorpay Subscriptions payload format,
 * timing-safe comparison, ownership & replay protection, gateway state inspection, and idempotency.
 */

import crypto from 'crypto';
import mongoose from 'mongoose';
import {
  getRazorpayConfig,
  getRazorpayInstance,
  formatRazorpayError,
} from '../config/razorpay.config.js';
import { getAuthoritativeBillingDetails, isPlaceholderPlanId } from './razorpayPlan.service.js';
import {
  getUserDownloadEntitlement,
  filterVerifiedPaidSubscriptions,
} from './downloadEntitlement.service.js';
import { executeRazorpayRead } from './razorpayResilience.service.js';
import UserSubscription from '../models/UserSubscription.model.js';
import PaymentTransaction from '../models/PaymentTransaction.model.js';
import logger from '../utils/logger.js';

/**
 * Constant-time comparison for hexadecimal HMAC signatures.
 * Returns false immediately if inputs are non-strings, non-hex, or unequal lengths.
 *
 * @param {string} expectedHex
 * @param {string} receivedHex
 * @returns {boolean}
 */
export function timingSafeHexCompare(expectedHex, receivedHex) {
  if (
    typeof expectedHex !== 'string' ||
    typeof receivedHex !== 'string' ||
    !expectedHex ||
    !receivedHex
  ) {
    return false;
  }

  const normExpected = expectedHex.trim().toLowerCase();
  const normReceived = receivedHex.trim().toLowerCase();

  if (!/^[0-9a-f]{64}$/.test(normExpected) || !/^[0-9a-f]{64}$/.test(normReceived)) {
    return false;
  }

  const bufA = Buffer.from(normExpected, 'hex');
  const bufB = Buffer.from(normReceived, 'hex');

  if (bufA.length !== bufB.length || bufA.length === 0) {
    return false;
  }

  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Computes the official Razorpay Subscription Checkout HMAC-SHA256 signature.
 * Official Razorpay Subscriptions verification payload:
 *   `${razorpay_payment_id}|${subscription_id}`
 *
 * @param {string} paymentId
 * @param {string} subscriptionId
 * @param {string} keySecret
 * @returns {string} Hex digest
 */
export function computeCheckoutSubscriptionSignature(paymentId, subscriptionId, keySecret) {
  const payload = `${paymentId}|${subscriptionId}`;
  return crypto.createHmac('sha256', keySecret).update(payload).digest('hex');
}

/**
 * Computes a one-way SHA-256 digest of a verified signature for safe audit storage.
 *
 * @param {string} signature
 * @returns {string}
 */
export function hashSignatureForAudit(signature) {
  return crypto.createHash('sha256').update(String(signature)).digest('hex');
}

/**
 * Executes an async database operation inside a MongoDB transaction when supported,
 * gracefully falling back to direct execution on standalone topologies.
 *
 * @template T
 * @param {(session: import('mongoose').ClientSession | null) => Promise<T>} work
 * @returns {Promise<T>}
 */
export async function runWithOptionalTransaction(work) {
  const session = await mongoose.startSession();
  try {
    let result;
    await session.withTransaction(async () => {
      result = await work(session);
    });
    return result;
  } catch (err) {
    const msg = err?.message || '';
    const isStandaloneTopologyError =
      err?.code === 20 ||
      msg.includes('Transaction numbers are only allowed on a replica set member') ||
      msg.includes('does not support retryable writes');

    if (isStandaloneTopologyError) {
      return work(null);
    }
    throw err;
  } finally {
    await session.endSession();
  }
}

/**
 * Adds one calendar month (preserving UTC day safely) for billing period fallback.
 *
 * @param {Date} fromDate
 * @returns {Date}
 */
export function computeDefaultCycleEnd(fromDate = new Date()) {
  const d = new Date(fromDate);
  d.setUTCMonth(d.getUTCMonth() + 1);
  return d;
}

/**
 * Safely upserts or updates a PaymentTransaction for a verified or inspected payment
 * without creating duplicates under concurrent verify + webhook execution.
 *
 * @param {object} params
 */
export async function upsertPaymentTransactionRecord({
  userId,
  subscriptionDoc,
  paymentId,
  subscriptionId,
  plan,
  amount,
  currency,
  status,
  paymentMethod = null,
  signatureVerified = false,
  signatureHash = null,
  failureReason = null,
  failureCode = null,
  capturedAt = null,
  paymentTimestamp = null,
  transactionType = null,
  cycleStart = null,
  cycleEnd = null,
  metadataPatch = {},
  session = null,
}) {
  const now = new Date();
  const updateSet = {
    user: userId,
    subscription: subscriptionDoc._id,
    plan,
    amount,
    currency,
    provider: 'razorpay',
    providerPaymentId: paymentId,
    providerSubscriptionId: subscriptionId,
    status,
    ...(paymentMethod ? { paymentMethod } : {}),
    ...(signatureVerified ? { signatureVerified: true, verifiedAt: now } : {}),
    ...(signatureHash ? { verifiedSignatureHash: signatureHash } : {}),
    ...(failureReason !== null ? { failureReason } : {}),
    ...(failureCode !== null ? { failureCode } : {}),
    ...(capturedAt ? { capturedAt } : {}),
    ...(paymentTimestamp ? { paymentTimestamp } : {}),
    ...(transactionType ? { transactionType } : {}),
    ...(cycleStart ? { cycleStart } : {}),
    ...(cycleEnd ? { cycleEnd } : {}),
  };

  // 1. Check if a transaction for this paymentId already exists
  const existingByPayment = await PaymentTransaction.findOne({ providerPaymentId: paymentId }).session(session);
  if (existingByPayment) {
    // Prevent downgrading a captured transaction to pending/created
    const statusToApply =
      existingByPayment.status === 'captured' && status !== 'refunded' ? 'captured' : status;

    const updated = await PaymentTransaction.findByIdAndUpdate(
      existingByPayment._id,
      {
        $set: {
          ...updateSet,
          status: statusToApply,
          capturedAt: existingByPayment.capturedAt || capturedAt || null,
          verifiedAt: existingByPayment.verifiedAt || (signatureVerified ? now : null),
          signatureVerified: Boolean(existingByPayment.signatureVerified || signatureVerified),
          verifiedSignatureHash: existingByPayment.verifiedSignatureHash || signatureHash || null,
          metadata: {
            ...(existingByPayment.metadata || {}),
            ...metadataPatch,
          },
        },
      },
      { returnDocument: 'after', session }
    );
    return updated;
  }

  // 2. Otherwise check if an unattached 'created' transaction exists for this subscription
  const initialCreatedTx = await PaymentTransaction.findOne({
    user: userId,
    providerSubscriptionId: subscriptionId,
    providerPaymentId: { $exists: false },
  })
    .sort({ createdAt: 1 })
    .session(session);

  if (initialCreatedTx) {
    try {
      const updated = await PaymentTransaction.findByIdAndUpdate(
        initialCreatedTx._id,
        {
          $set: {
            ...updateSet,
            metadata: {
              ...(initialCreatedTx.metadata || {}),
              ...metadataPatch,
            },
          },
        },
        { returnDocument: 'after', session }
      );
      return updated;
    } catch (err) {
      if (err?.code === 11000) {
        // Concurrent request inserted paymentId first; re-fetch and update
        const raced = await PaymentTransaction.findOne({ providerPaymentId: paymentId }).session(session);
        if (raced) return raced;
      }
      throw err;
    }
  }

  // 3. Create new transaction record (e.g., recurring renewal charge)
  try {
    const [created] = await PaymentTransaction.create(
      [
        {
          ...updateSet,
          idempotencyKey: `pay_${paymentId}`,
          metadata: metadataPatch,
        },
      ],
      session ? { session } : undefined
    );
    return created;
  } catch (err) {
    if (err?.code === 11000) {
      const raced = await PaymentTransaction.findOne({ providerPaymentId: paymentId }).session(session);
      if (raced) return raced;
    }
    throw err;
  }
}

/**
 * Verifies a Razorpay Subscriptions Checkout callback payload securely.
 *
 * Security invariants:
 * 1. Validates required fields and formats.
 * 2. Verifies ownership against authenticated userId.
 * 3. Verifies subscription ID against stored backend UserSubscription record.
 * 4. Computes HMAC-SHA256 using stored subscriptionId and server keySecret with timingSafeEqual.
 * 5. Rejects cross-user/cross-subscription payment replays.
 * 6. Fetches authoritative payment & subscription status from Razorpay (never activates from signature alone).
 * 7. Grants paid download entitlements ONLY when payment is captured AND subscription is active.
 *
 * @param {string|import('mongoose').Types.ObjectId} userId
 * @param {object} payload
 * @param {string} payload.razorpay_payment_id
 * @param {string} payload.razorpay_subscription_id
 * @param {string} payload.razorpay_signature
 * @param {object} [options]
 * @param {object} [options.razorpayClient] Optional Razorpay SDK instance (useful for deterministic unit tests)
 */
export async function verifyCheckoutPayment(userId, payload = {}, options = {}) {
  if (!userId) {
    const err = new Error('Authentication required to verify payment.');
    err.statusCode = 401;
    err.code = 'UNAUTHENTICATED';
    throw err;
  }

  const paymentId = typeof payload.razorpay_payment_id === 'string' ? payload.razorpay_payment_id.trim() : '';
  const subscriptionId =
    typeof payload.razorpay_subscription_id === 'string' ? payload.razorpay_subscription_id.trim() : '';
  const signature = typeof payload.razorpay_signature === 'string' ? payload.razorpay_signature.trim() : '';

  if (!paymentId || !subscriptionId || !signature) {
    const err = new Error(
      'Missing required verification fields: razorpay_payment_id, razorpay_subscription_id, and razorpay_signature are all required.'
    );
    err.statusCode = 400;
    err.code = 'MISSING_VERIFICATION_FIELDS';
    throw err;
  }

  // Validate identifier formats before touching gateway or DB
  if (!/^pay_[A-Za-z0-9_-]{4,64}$/.test(paymentId) || !/^sub_[A-Za-z0-9_-]{4,64}$/.test(subscriptionId)) {
    const err = new Error('Malformed Razorpay payment or subscription identifier.');
    err.statusCode = 400;
    err.code = 'MALFORMED_PAYMENT_IDENTIFIERS';
    throw err;
  }

  if (!/^[0-9a-fA-F]{64}$/.test(signature)) {
    const err = new Error('Malformed Razorpay signature format.');
    err.statusCode = 400;
    err.code = 'INVALID_PAYMENT_SIGNATURE';
    throw err;
  }

  const config = getRazorpayConfig();
  if (!config.keySecret) {
    const err = new Error('Razorpay payment verification is temporarily unavailable (missing key secret).');
    err.statusCode = 503;
    err.code = 'RAZORPAY_NOT_CONFIGURED';
    throw err;
  }

  // 1. Cross-user / cross-subscription replay detection
  const signatureHash = hashSignatureForAudit(signature);
  const existingPaymentTx = await PaymentTransaction.findOne({ providerPaymentId: paymentId }).lean();
  if (existingPaymentTx) {
    if (existingPaymentTx.user.toString() !== userId.toString()) {
      const err = new Error('Payment replay rejected: payment belongs to another account.');
      err.statusCode = 403;
      err.code = 'PAYMENT_OWNERSHIP_MISMATCH';
      throw err;
    }

    if (
      existingPaymentTx.providerSubscriptionId &&
      existingPaymentTx.providerSubscriptionId !== subscriptionId
    ) {
      const err = new Error('Payment replay rejected: payment ID does not match the specified subscription.');
      err.statusCode = 409;
      err.code = 'PAYMENT_REPLAY_REJECTED';
      throw err;
    }

    if (
      existingPaymentTx.signatureVerified &&
      existingPaymentTx.verifiedSignatureHash &&
      existingPaymentTx.verifiedSignatureHash !== signatureHash
    ) {
      const err = new Error('Signature replay rejected: mismatched signature for an already verified payment.');
      err.statusCode = 409;
      err.code = 'SIGNATURE_REPLAY_MISMATCH';
      throw err;
    }
  }

  // 2. Locate stored subscription and validate ownership
  const storedSubscription = await UserSubscription.findOne({
    razorpaySubscriptionId: subscriptionId,
    paymentProvider: 'razorpay',
  });

  if (!storedSubscription) {
    const err = new Error('Subscription record not found for verification.');
    err.statusCode = 404;
    err.code = 'SUBSCRIPTION_NOT_FOUND';
    throw err;
  }

  if (storedSubscription.user.toString() !== userId.toString()) {
    const err = new Error('Access denied: subscription does not belong to the authenticated user.');
    err.statusCode = 403;
    err.code = 'SUBSCRIPTION_OWNERSHIP_MISMATCH';
    throw err;
  }

  if (!storedSubscription.razorpayPlanId || isPlaceholderPlanId(storedSubscription.razorpayPlanId)) {
    const err = new Error('Subscription references an invalid or placeholder plan ID.');
    err.statusCode = 400;
    err.code = 'UNVERIFIED_PLAN_ID';
    throw err;
  }

  // 3. Cryptographic HMAC-SHA256 verification against stored subscriptionId
  const expectedSignature = computeCheckoutSubscriptionSignature(
    paymentId,
    storedSubscription.razorpaySubscriptionId,
    config.keySecret
  );

  if (!timingSafeHexCompare(expectedSignature, signature)) {
    logger.warn(
      `[RazorpayVerify] Signature mismatch for subscription ${subscriptionId} (user: ${userId}, payment: ${paymentId})`
    );
    const err = new Error('Invalid payment signature. Verification rejected.');
    err.statusCode = 400;
    err.code = 'INVALID_PAYMENT_SIGNATURE';
    throw err;
  }

  // 4. Idempotent fast path if already verified & activated for this exact payment
  if (
    storedSubscription.status === 'active' &&
    storedSubscription.lastPaymentId === paymentId &&
    existingPaymentTx?.signatureVerified &&
    existingPaymentTx?.status === 'captured'
  ) {
    const billing = getAuthoritativeBillingDetails(storedSubscription.plan);
    const entitlement = await getUserDownloadEntitlement(userId);
    return {
      verified: true,
      activated: true,
      alreadyVerified: true,
      status: storedSubscription.status,
      subscriptionStatus: storedSubscription.subscriptionStatus,
      paymentStatus: 'captured',
      subscriptionId: storedSubscription.razorpaySubscriptionId,
      paymentId,
      plan: storedSubscription.plan,
      planName: billing.name,
      dailyDownloadLimit: billing.dailyDownloadLimit,
      entitlement,
      message: 'Payment signature and subscription activation already verified.',
    };
  }

  // Do not reactivate terminal/halted subscriptions via checkout replay
  if (
    storedSubscription.status === 'cancelled' ||
    ['cancelled', 'completed', 'halted'].includes(storedSubscription.subscriptionStatus)
  ) {
    const billing = getAuthoritativeBillingDetails(storedSubscription.plan);
    const entitlement = await getUserDownloadEntitlement(userId);
    return {
      verified: true,
      activated: false,
      alreadyVerified: Boolean(existingPaymentTx?.signatureVerified),
      status: storedSubscription.status,
      subscriptionStatus: storedSubscription.subscriptionStatus,
      paymentStatus: existingPaymentTx?.status || 'unknown',
      subscriptionId: storedSubscription.razorpaySubscriptionId,
      paymentId,
      plan: storedSubscription.plan,
      planName: billing.name,
      dailyDownloadLimit: billing.dailyDownloadLimit,
      entitlement,
      message: `Subscription is currently '${storedSubscription.subscriptionStatus}' and cannot be activated.`,
    };
  }

  // 5. Query Razorpay API to establish actual payment & subscription state (timeout + 429/5xx resilient)
  const razorpayClient = options.razorpayClient || getRazorpayInstance();
  let paymentEntity;
  let rzpSubEntity;

  try {
    const readOpts = {
      timeoutMs: options.timeoutMs,
      maxRetries: options.maxRetries ?? 1,
      baseDelayMs: 150,
    };
    [paymentEntity, rzpSubEntity] = await Promise.all([
      executeRazorpayRead(() => razorpayClient.payments.fetch(paymentId), {
        ...readOpts,
        operationName: `Razorpay payments.fetch(${paymentId})`,
      }),
      executeRazorpayRead(
        () => razorpayClient.subscriptions.fetch(storedSubscription.razorpaySubscriptionId),
        {
          ...readOpts,
          operationName: `Razorpay subscriptions.fetch(${storedSubscription.razorpaySubscriptionId})`,
        }
      ),
    ]);
  } catch (gatewayErr) {
    const formatted = formatRazorpayError(gatewayErr);
    logger.warn(
      `[RazorpayVerify] Failed to fetch gateway state for ${subscriptionId}/${paymentId}: ${formatted}`
    );
    const err = new Error(
      `Unable to confirm payment state with payment gateway: ${formatted}`
    );
    err.statusCode = gatewayErr?.statusCode && gatewayErr.statusCode >= 400 && gatewayErr.statusCode < 500
      ? 400
      : gatewayErr?.statusCode === 504
      ? 504
      : 502;
    err.code = gatewayErr?.code || 'GATEWAY_VERIFICATION_FETCH_FAILED';
    throw err;
  }

  if (!paymentEntity || !rzpSubEntity) {
    const err = new Error('Gateway returned incomplete payment or subscription state.');
    err.statusCode = 502;
    err.code = 'INCOMPLETE_GATEWAY_RESPONSE';
    throw err;
  }

  // Enforce authoritative backend plan pricing & currency parity
  const authoritativeBilling = getAuthoritativeBillingDetails(storedSubscription.plan);
  if (
    typeof paymentEntity.amount === 'number' &&
    paymentEntity.amount !== authoritativeBilling.amountInPaise
  ) {
    const err = new Error(
      `Payment amount mismatch: expected ${authoritativeBilling.amountInPaise} paise, got ${paymentEntity.amount}.`
    );
    err.statusCode = 400;
    err.code = 'PAYMENT_AMOUNT_MISMATCH';
    throw err;
  }

  if (
    paymentEntity.currency &&
    String(paymentEntity.currency).toUpperCase() !== authoritativeBilling.currency
  ) {
    const err = new Error(
      `Payment currency mismatch: expected ${authoritativeBilling.currency}, got ${paymentEntity.currency}.`
    );
    err.statusCode = 400;
    err.code = 'PAYMENT_CURRENCY_MISMATCH';
    throw err;
  }

  if (
    paymentEntity.subscription_id &&
    paymentEntity.subscription_id !== storedSubscription.razorpaySubscriptionId
  ) {
    const err = new Error('Payment entity belongs to a different Razorpay subscription.');
    err.statusCode = 400;
    err.code = 'SUBSCRIPTION_PAYMENT_MISMATCH';
    throw err;
  }

  // 6. Evaluate strict activation eligibility (NEVER activate purely from signature)
  const gatewayPaymentStatus = String(paymentEntity.status || 'created').toLowerCase();
  const gatewaySubStatus = String(rzpSubEntity.status || 'created').toLowerCase();

  const canActivateNow = gatewayPaymentStatus === 'captured' && gatewaySubStatus === 'active';

  const mappedTxStatus = ['created', 'authorized', 'captured', 'failed', 'refunded'].includes(
    gatewayPaymentStatus
  )
    ? gatewayPaymentStatus
    : 'pending';

  // 7. Atomically persist verification result & conditional activation in MongoDB
  const updatedSub = await runWithOptionalTransaction(async (session) => {
    const freshSub = await UserSubscription.findById(storedSubscription._id).session(session);
    if (!freshSub) {
      const err = new Error('Subscription disappeared during verification.');
      err.statusCode = 404;
      throw err;
    }

    // Do not resurrect terminal or halted states changed concurrently by webhook
    if (
      freshSub.status === 'cancelled' ||
      ['cancelled', 'completed', 'halted'].includes(freshSub.subscriptionStatus)
    ) {
      return freshSub;
    }

    const now = new Date();
    await upsertPaymentTransactionRecord({
      userId: freshSub.user,
      subscriptionDoc: freshSub,
      paymentId,
      subscriptionId: freshSub.razorpaySubscriptionId,
      plan: freshSub.plan,
      amount: authoritativeBilling.amountInPaise,
      currency: authoritativeBilling.currency,
      status: mappedTxStatus,
      paymentMethod: paymentEntity.method || null,
      signatureVerified: true,
      signatureHash,
      failureReason: paymentEntity.error_description || null,
      failureCode: paymentEntity.error_code || null,
      capturedAt: gatewayPaymentStatus === 'captured' ? now : null,
      paymentTimestamp: paymentEntity.created_at ? new Date(paymentEntity.created_at * 1000) : now,
      metadataPatch: {
        verifiedVia: 'checkout_verify_endpoint',
        gatewayPaymentStatus,
        gatewaySubscriptionStatus: gatewaySubStatus,
      },
      session,
    });

    freshSub.verifiedAt = freshSub.verifiedAt || now;

    if (canActivateNow) {
      const periodStart = rzpSubEntity.current_start
        ? new Date(rzpSubEntity.current_start * 1000)
        : freshSub.startDate || now;
      const periodEnd = rzpSubEntity.current_end
        ? new Date(rzpSubEntity.current_end * 1000)
        : computeDefaultCycleEnd(periodStart);
      const nextBilling = rzpSubEntity.charge_at
        ? new Date(rzpSubEntity.charge_at * 1000)
        : periodEnd;

      freshSub.status = 'active';
      freshSub.subscriptionStatus = 'active';
      freshSub.autoRenew = !freshSub.cancelAtCycleEnd;
      freshSub.paymentId = paymentId;
      freshSub.lastPaymentId = paymentId;
      freshSub.lastSuccessfulPaymentAt = freshSub.lastSuccessfulPaymentAt || now;
      freshSub.lastFailureReason = null;
      freshSub.activatedAt = freshSub.activatedAt || now;
      freshSub.startDate = freshSub.startDate || periodStart;
      freshSub.currentPeriodStart = periodStart;
      freshSub.currentPeriodEnd = periodEnd;
      freshSub.endDate = periodEnd;
      freshSub.effectiveExpiryDate = periodEnd;
      freshSub.nextBillingAt = nextBilling;
    } else if (freshSub.status !== 'active') {
      // Payment authorized/pending/failed or subscription not yet active -> strictly stay pending!
      freshSub.status = 'pending';
      freshSub.subscriptionStatus = ['authenticated', 'pending', 'created'].includes(gatewaySubStatus)
        ? gatewaySubStatus
        : 'pending';
      if (gatewayPaymentStatus === 'failed') {
        freshSub.lastFailedPaymentId = paymentId;
        freshSub.lastFailedPaymentAt = now;
        freshSub.lastFailureReason = paymentEntity.error_description || 'Checkout payment failed';
      }
    }

    await freshSub.save({ session: session || undefined });
    return freshSub;
  });

  // 8. Refresh authoritative download entitlement (remains Free if subscription is still pending)
  const entitlement = await getUserDownloadEntitlement(userId);
  const isActiveNow = updatedSub.status === 'active';

  if (gatewayPaymentStatus === 'failed') {
    const err = new Error(
      paymentEntity.error_description || 'Payment failed at gateway. Subscription was not activated.'
    );
    err.statusCode = 402;
    err.code = 'PAYMENT_FAILED';
    err.details = {
      verified: true,
      activated: false,
      status: updatedSub.status,
      subscriptionStatus: updatedSub.subscriptionStatus,
      paymentStatus: 'failed',
      entitlement,
    };
    throw err;
  }

  return {
    verified: true,
    activated: isActiveNow,
    alreadyVerified: false,
    status: updatedSub.status,
    subscriptionStatus: updatedSub.subscriptionStatus,
    paymentStatus: gatewayPaymentStatus,
    subscriptionId: updatedSub.razorpaySubscriptionId,
    paymentId,
    plan: updatedSub.plan,
    planName: authoritativeBilling.name,
    dailyDownloadLimit: authoritativeBilling.dailyDownloadLimit,
    entitlement,
    message: isActiveNow
      ? `${authoritativeBilling.name} subscription verified and activated.`
      : 'Payment signature verified. Subscription activation is pending confirmation from the payment gateway.',
  };
}

/**
 * Retrieves the authenticated user's authoritative current subscription, billing cycle,
 * cancellation metadata, latest payment state, and download entitlement.
 *
 * @param {string|import('mongoose').Types.ObjectId} userId
 */
export async function getUserSubscriptionSummary(userId) {
  const now = new Date();
  const entitlement = await getUserDownloadEntitlement(userId, now);
  const currentPlanInfo = getAuthoritativeBillingDetails(entitlement.plan);

  const recentSubs = await UserSubscription.find({
    user: userId,
    paymentProvider: 'razorpay',
  })
    .sort({ createdAt: -1 })
    .limit(5)
    .select(
      'plan status subscriptionStatus paymentProvider razorpayPlanId razorpaySubscriptionId paymentId billingInterval billingAmount currency startDate endDate currentPeriodStart currentPeriodEnd nextBillingAt autoRenew cancelAtCycleEnd cancellationRequestedAt cancelledAt effectiveExpiryDate haltedAt completedAt activatedAt lastPaymentId lastSuccessfulPaymentAt lastFailedPaymentId lastFailedPaymentAt lastFailureReason renewalAttempts successfulRenewalCount lastReconciledAt createdAt updatedAt'
    )
    .lean();

  const latestPaymentTx = await PaymentTransaction.findOne({ user: userId })
    .sort({ createdAt: -1 })
    .select(
      'plan amount currency providerPaymentId providerSubscriptionId status paymentMethod failureReason failureCode transactionType cycleStart cycleEnd attemptCount capturedAt paymentTimestamp createdAt'
    )
    .lean();

  const activeCandidates = recentSubs.filter(
    (s) =>
      s.status === 'active' &&
      (!s.startDate || new Date(s.startDate) <= now) &&
      (!s.endDate || new Date(s.endDate) >= now)
  );
  const verifiedActiveSubs = await filterVerifiedPaidSubscriptions(activeCandidates, now);
  const activeSubscription = verifiedActiveSubs[0] || null;

  const isVerifiedId = activeSubscription?._id?.toString();
  const pendingSubscription =
    recentSubs.find(
      (s) =>
        s.status === 'pending' ||
        (s.status === 'active' && s._id?.toString() !== isVerifiedId && (!s.endDate || new Date(s.endDate) >= now))
    ) || null;
  const latestSubscription = activeSubscription || pendingSubscription || recentSubs[0] || null;

  const isExpiredLocally =
    latestSubscription?.status === 'active' &&
    latestSubscription?.endDate &&
    new Date(latestSubscription.endDate) < now;

  const isUnverifiedDrift =
    !activeSubscription &&
    latestSubscription?.status === 'active' &&
    !isExpiredLocally;

  const displaySubscriptionStatus = isExpiredLocally
    ? 'expired'
    : isUnverifiedDrift
      ? latestSubscription?.subscriptionStatus === 'active'
        ? 'created'
        : latestSubscription?.subscriptionStatus || 'created'
      : latestSubscription?.subscriptionStatus || (entitlement.isPaid ? 'active' : 'free');

  const displayInternalStatus = isExpiredLocally
    ? 'expired'
    : isUnverifiedDrift
      ? 'pending'
      : latestSubscription?.status || (entitlement.isPaid ? 'active' : 'free');

  return {
    currentPlan: entitlement.plan,
    planName: entitlement.planName,
    monthlyPrice: currentPlanInfo.priceInINR,
    amountInPaise: currentPlanInfo.amountInPaise,
    currency: currentPlanInfo.currency,
    billingPeriod: 'monthly',
    dailyDownloadLimit: entitlement.dailyLimit,
    isUnlimited: entitlement.isUnlimited,
    internalStatus: displayInternalStatus,
    subscriptionStatus: displaySubscriptionStatus,
    currentPeriodStart: latestSubscription?.currentPeriodStart || null,
    currentPeriodEnd: latestSubscription?.currentPeriodEnd || latestSubscription?.endDate || null,
    nextBillingDate:
      latestSubscription?.cancelAtCycleEnd ||
      ['cancelled', 'halted', 'completed', 'expired'].includes(displaySubscriptionStatus)
        ? null
        : latestSubscription?.nextBillingAt || null,
    activatedAt: latestSubscription?.activatedAt || null,
    autoRenew: Boolean(latestSubscription?.autoRenew && !latestSubscription?.cancelAtCycleEnd),
    cancelAtCycleEnd: Boolean(latestSubscription?.cancelAtCycleEnd),
    cancellationRequestedAt: latestSubscription?.cancellationRequestedAt || null,
    cancelledAt: latestSubscription?.cancelledAt || null,
    effectiveExpiryDate:
      latestSubscription?.effectiveExpiryDate ||
      latestSubscription?.cancelledAt ||
      latestSubscription?.currentPeriodEnd ||
      latestSubscription?.endDate ||
      null,
    renewalAttempts: latestSubscription?.renewalAttempts || 0,
    successfulRenewalCount: latestSubscription?.successfulRenewalCount || 0,
    lastFailedPaymentAt: latestSubscription?.lastFailedPaymentAt || null,
    lastFailureReason: latestSubscription?.lastFailureReason || null,
    latestPayment: latestPaymentTx
      ? {
          paymentId: latestPaymentTx.providerPaymentId || null,
          subscriptionId: latestPaymentTx.providerSubscriptionId || null,
          plan: latestPaymentTx.plan,
          amount: latestPaymentTx.amount,
          currency: latestPaymentTx.currency,
          status: latestPaymentTx.status,
          paymentMethod: latestPaymentTx.paymentMethod || null,
          transactionType: latestPaymentTx.transactionType || 'initial',
          failureReason: latestPaymentTx.failureReason || null,
          failureCode: latestPaymentTx.failureCode || null,
          timestamp:
            latestPaymentTx.capturedAt ||
            latestPaymentTx.paymentTimestamp ||
            latestPaymentTx.createdAt,
        }
      : null,
    entitlement,
    activeSubscription,
    pendingSubscription,
    latestSubscription,
    recentSubscriptions: recentSubs,
  };
}
