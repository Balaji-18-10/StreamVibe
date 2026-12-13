import DownloadQuota from '../models/DownloadQuota.model.js';
import UserSubscription, { isPlaceholderPlanId } from '../models/UserSubscription.model.js';
import PaymentTransaction from '../models/PaymentTransaction.model.js';
import User from '../models/User.model.js';
import logger from '../utils/logger.js';
import {
  APP_TIMEZONE,
  SUBSCRIPTION_PLANS,
  normalizePlan,
  getPlanLimits,
} from '../config/downloadEntitlement.config.js';

/**
 * Calculates the current quotaDate (YYYY-MM-DD) and next midnight reset timestamp in Asia/Kolkata.
 * 
 * @param {Date|string|number} [dateInput=new Date()]
 * @returns {{ quotaDate: string, resetAt: Date }}
 */
export function getKolkataQuotaDateAndReset(dateInput = new Date()) {
  const date = new Date(dateInput);
  
  // Format YYYY-MM-DD in Asia/Kolkata
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: APP_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  const quotaDate = formatter.format(date); // e.g. "2026-11-26"
  const [year, month, day] = quotaDate.split('-').map(Number);

  // The next midnight in Asia/Kolkata is year-(month)-(day+1) 00:00:00 IST.
  // IST is UTC+5:30. In UTC, that moment is Date.UTC(year, month - 1, day + 1, 0, 0, 0) - 5h30m.
  const nextDayMidnightUtc = Date.UTC(year, month - 1, day + 1, 0, 0, 0, 0) - (5 * 60 + 30) * 60 * 1000;
  const resetAt = new Date(nextDayMidnightUtc);

  return { quotaDate, resetAt };
}

/**
 * Determines whether a subscription record represents a Razorpay-backed subscription.
 *
 * @param {object} sub
 * @returns {boolean}
 */
export function isRazorpaySubscriptionDoc(sub) {
  return Boolean(sub && (sub.paymentProvider === 'razorpay' || sub.razorpaySubscriptionId));
}

/**
 * Filters a list of UserSubscription documents to ONLY those that are genuinely
 * eligible for paid entitlement at `currentDate`.
 *
 * Strict Security Rule for Razorpay-backed subscriptions:
 * - Local `status` must be `'active'` AND `subscriptionStatus` must be `'active'`
 *   (never `'created'`, `'authenticated'`, `'pending'`, `'halted'`, `'cancelled'`, `'completed'`, `'expired'`).
 * - Must reference a non-placeholder `razorpayPlanId` and a `razorpaySubscriptionId`.
 * - Must have successful payment evidence: non-empty payment reference (`lastPaymentId` or `paymentId`)
 *   AND a matching `captured` `PaymentTransaction` in MongoDB.
 * - Non-Razorpay legacy records (`paymentProvider === 'none'` with no `razorpaySubscriptionId`) remain supported.
 *
 * @param {Array<object>} subs
 * @param {Date} [currentDate=new Date()]
 * @returns {Promise<Array<object>>}
 */
export async function filterVerifiedPaidSubscriptions(subs = [], currentDate = new Date()) {
  if (!Array.isArray(subs) || subs.length === 0) {
    return [];
  }

  const timeValidSubs = subs.filter((sub) => {
    if (!sub || sub.status !== 'active') return false;
    const isStarted = !sub.startDate || new Date(sub.startDate) <= currentDate;
    const isNotExpired = !sub.endDate || new Date(sub.endDate) >= currentDate;
    return isStarted && isNotExpired;
  });

  if (timeValidSubs.length === 0) {
    return [];
  }

  const razorpaySubs = timeValidSubs.filter((sub) => isRazorpaySubscriptionDoc(sub));
  if (razorpaySubs.length === 0) {
    return timeValidSubs;
  }

  // Pre-screen Razorpay structural & payment reference fields before querying transactions
  const structurallyValidRzpSubs = razorpaySubs.filter((sub) => {
    if (sub.subscriptionStatus !== 'active') {
      logger.warn(
        `[EntitlementGuard] Ignoring Razorpay subscription ${sub.razorpaySubscriptionId || sub._id}: subscriptionStatus is '${sub.subscriptionStatus}' (not 'active').`
      );
      return false;
    }
    if (!sub.razorpaySubscriptionId || !sub.razorpayPlanId || isPlaceholderPlanId(sub.razorpayPlanId)) {
      logger.warn(
        `[EntitlementGuard] Ignoring Razorpay subscription ${sub._id}: missing or placeholder gateway IDs.`
      );
      return false;
    }
    const paymentRef = sub.lastPaymentId || sub.paymentId;
    if (!paymentRef || typeof paymentRef !== 'string' || !paymentRef.trim()) {
      logger.warn(
        `[EntitlementGuard] Ignoring local active Razorpay subscription ${sub.razorpaySubscriptionId}: missing captured payment ID.`
      );
      return false;
    }
    return true;
  });

  let capturedTxs = [];
  if (structurallyValidRzpSubs.length > 0) {
    const subObjectIds = structurallyValidRzpSubs.map((s) => s._id).filter(Boolean);
    const rzpSubIds = structurallyValidRzpSubs.map((s) => s.razorpaySubscriptionId).filter(Boolean);
    capturedTxs = await PaymentTransaction.find({
      status: 'captured',
      $or: [
        ...(subObjectIds.length > 0 ? [{ subscription: { $in: subObjectIds } }] : []),
        ...(rzpSubIds.length > 0 ? [{ providerSubscriptionId: { $in: rzpSubIds } }] : []),
      ],
    })
      .select('subscription providerSubscriptionId providerPaymentId signatureVerified status')
      .lean();
  }

  const validRzpIdSet = new Set();
  for (const sub of structurallyValidRzpSubs) {
    const subIdStr = sub._id?.toString();
    const paymentRefs = [sub.lastPaymentId, sub.paymentId].filter(
      (p) => typeof p === 'string' && p.trim().length > 0
    );

    const hasCapturedEvidence = capturedTxs.some((tx) => {
      const sameSub =
        (subIdStr && tx.subscription?.toString() === subIdStr) ||
        (sub.razorpaySubscriptionId && tx.providerSubscriptionId === sub.razorpaySubscriptionId);
      if (!sameSub || tx.status !== 'captured') return false;
      if (tx.providerPaymentId) {
        return paymentRefs.includes(tx.providerPaymentId);
      }
      return true;
    });

    if (hasCapturedEvidence) {
      validRzpIdSet.add(subIdStr || sub.razorpaySubscriptionId);
    } else {
      logger.warn(
        `[EntitlementGuard] Rejecting paid access for Razorpay subscription ${sub.razorpaySubscriptionId}: no matching captured PaymentTransaction.`
      );
    }
  }

  return timeValidSubs.filter((sub) => {
    if (!isRazorpaySubscriptionDoc(sub)) return true;
    return validRzpIdSet.has(sub._id?.toString() || sub.razorpaySubscriptionId);
  });
}

/**
 * Resolves the user's authoritative effective subscription plan.
 * Checks UserSubscription records first; falls back to User profile if applicable;
 * defaults to 'free' if no active valid subscription is found or if expired/cancelled/future-dated/unverified.
 * 
 * @param {string|mongoose.Types.ObjectId} userId
 * @param {Date} [now=new Date()]
 * @returns {Promise<{ plan: string, isPaid: boolean, subscription: object|null, reason: string }>}
 */
export async function getEffectiveUserSubscription(userId, now = new Date()) {
  const currentDate = new Date(now);

  // Query UserSubscription collection for active candidate records
  const candidateSubs = await UserSubscription.find({
    user: userId,
    status: 'active',
    startDate: { $lte: currentDate },
    $or: [
      { endDate: { $exists: false } },
      { endDate: null },
      { endDate: { $gte: currentDate } },
    ],
  }).lean();

  const userSubs = await filterVerifiedPaidSubscriptions(candidateSubs, currentDate);

  if (userSubs && userSubs.length > 0) {
    // Plan priority order: gold > silver > bronze > free
    const tierPriority = { gold: 4, silver: 3, bronze: 2, free: 1 };
    
    // Sort subscriptions to pick the highest active tier
    userSubs.sort((a, b) => {
      const pA = tierPriority[normalizePlan(a.plan)] || 1;
      const pB = tierPriority[normalizePlan(b.plan)] || 1;
      return pB - pA;
    });

    const activeSub = userSubs[0];
    const plan = normalizePlan(activeSub.plan);

    return {
      plan,
      isPaid: plan !== 'free',
      subscription: activeSub,
      reason: 'Active subscription verified',
    };
  }

  // Check fallback on User model in case subscription is stored on user
  const user = await User.findById(userId).select('subscription subscriptionPlan').lean();
  if (user) {
    // If user has subscription object
    if (user.subscription && typeof user.subscription === 'object') {
      const sub = user.subscription;
      const isActive = sub.status === 'active';
      const isStarted = !sub.startDate || new Date(sub.startDate) <= currentDate;
      const isNotExpired = !sub.endDate || new Date(sub.endDate) >= currentDate;

      if (isActive && isStarted && isNotExpired && sub.plan) {
        const plan = normalizePlan(sub.plan);
        return {
          plan,
          isPaid: plan !== 'free',
          subscription: sub,
          reason: 'Active user profile subscription verified',
        };
      }
    }
  }

  // Default to Free tier
  return {
    plan: 'free',
    isPaid: false,
    subscription: null,
    reason: 'No active paid subscription found or subscription expired/inactive. Defaulting to Free tier.',
  };
}

/**
 * Atomically retrieves or initializes the user's DownloadQuota record for today (in Asia/Kolkata).
 * Handles mid-day subscription upgrades/downgrades gracefully.
 * 
 * @param {string|mongoose.Types.ObjectId} userId
 * @param {Date} [date=new Date()]
 * @returns {Promise<DownloadQuota>}
 */
export async function getOrCreateDailyQuota(userId, date = new Date()) {
  const { quotaDate, resetAt } = getKolkataQuotaDateAndReset(date);
  const { plan: effectivePlan } = await getEffectiveUserSubscription(userId, date);
  const planLimits = getPlanLimits(effectivePlan);

  const dailyLimit = planLimits.dailyLimit; // null if unlimited (Gold)
  const isUnlimited = planLimits.isUnlimited; // true for Gold
  const initialRemaining = isUnlimited ? null : dailyLimit;

  // Use atomic upsert to prevent duplicate records or concurrency race conditions
  let quota = await DownloadQuota.findOneAndUpdate(
    { user: userId, quotaDate },
    {
      $setOnInsert: {
        user: userId,
        subscriptionPlan: effectivePlan,
        dailyLimit,
        isUnlimited,
        usedCount: 0,
        reservedCount: 0,
        remainingCount: initialRemaining,
        quotaDate,
        resetAt,
      },
    },
    { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true }
  );

  // Synchronize quota if user's subscription tier changed today or limits updated
  let needsSave = false;
  if (quota.subscriptionPlan !== effectivePlan || quota.isUnlimited !== isUnlimited) {
    quota.subscriptionPlan = effectivePlan;
    quota.dailyLimit = dailyLimit;
    quota.isUnlimited = isUnlimited;
    quota.resetAt = resetAt;
    quota.remainingCount = isUnlimited
      ? null
      : Math.max(0, dailyLimit - (quota.usedCount || 0) - (quota.reservedCount || 0));
    needsSave = true;
  } else if (!isUnlimited) {
    const expectedRemaining = Math.max(
      0,
      dailyLimit - (quota.usedCount || 0) - (quota.reservedCount || 0)
    );
    if (quota.remainingCount !== expectedRemaining) {
      quota.remainingCount = expectedRemaining;
      needsSave = true;
    }
  }

  if (needsSave) {
    await quota.save();
  }

  return quota;
}

/**
 * Returns structured download quota info for an authenticated user.
 * 
 * @param {string|mongoose.Types.ObjectId} userId
 * @param {Date} [date=new Date()]
 * @returns {Promise<object>}
 */
export async function getUserDownloadQuota(userId, date = new Date()) {
  const quota = await getOrCreateDailyQuota(userId, date);
  const planInfo = getPlanLimits(quota.subscriptionPlan);

  const canDownload = quota.isUnlimited || (quota.remainingCount !== null && quota.remainingCount > 0);

  return {
    quotaId: quota._id,
    user: quota.user,
    subscriptionPlan: quota.subscriptionPlan,
    planName: planInfo.name,
    dailyLimit: quota.dailyLimit,
    isUnlimited: quota.isUnlimited,
    usedCount: quota.usedCount,
    reservedCount: quota.reservedCount,
    remainingCount: quota.remainingCount,
    quotaDate: quota.quotaDate,
    resetAt: quota.resetAt.toISOString(),
    timezone: APP_TIMEZONE,
    canDownload,
  };
}

/**
 * Returns structured download entitlement decision for an authenticated user.
 * 
 * @param {string|mongoose.Types.ObjectId} userId
 * @param {Date} [date=new Date()]
 * @returns {Promise<object>}
 */
export async function getUserDownloadEntitlement(userId, date = new Date()) {
  const quota = await getOrCreateDailyQuota(userId, date);
  const planInfo = getPlanLimits(quota.subscriptionPlan);

  const hasPermission = quota.isUnlimited || (quota.remainingCount !== null && quota.remainingCount > 0);
  
  let reason = null;
  if (!hasPermission) {
    reason = `Daily download quota exceeded for plan '${planInfo.name}'. Please upgrade your subscription or wait until midnight IST.`;
  }

  return {
    hasPermission,
    plan: quota.subscriptionPlan,
    planName: planInfo.name,
    isUnlimited: quota.isUnlimited,
    dailyLimit: quota.dailyLimit,
    usedCount: quota.usedCount,
    reservedCount: quota.reservedCount,
    remainingQuota: quota.remainingCount,
    quotaDate: quota.quotaDate,
    resetAt: quota.resetAt.toISOString(),
    timezone: APP_TIMEZONE,
    reason,
  };
}

/**
 * Atomic helper to reserve a download slot (e.g. before initiating download processing).
 * Never permits remaining quota to fall below 0.
 * 
 * @param {string|mongoose.Types.ObjectId} userId
 * @param {Date} [date=new Date()]
 * @returns {Promise<{ success: boolean, quota?: object, error?: string }>}
 */
export async function atomicReserveQuota(userId, date = new Date()) {
  const quota = await getOrCreateDailyQuota(userId, date);

  if (quota.isUnlimited) {
    await DownloadQuota.updateOne(
      { _id: quota._id },
      { $inc: { reservedCount: 1 } }
    );
    const updated = await DownloadQuota.findById(quota._id);
    return { success: true, quota: updated };
  }

  // Limited plan: atomically decrement remainingCount if > 0 and increment reservedCount
  const updated = await DownloadQuota.findOneAndUpdate(
    { _id: quota._id, remainingCount: { $gt: 0 } },
    {
      $inc: { reservedCount: 1, remainingCount: -1 },
    },
    { returnDocument: 'after' }
  );

  if (!updated) {
    return {
      success: false,
      error: 'Insufficient download quota remaining for today.',
    };
  }

  return { success: true, quota: updated };
}

/**
 * Atomic helper to release a previously reserved download slot (e.g. if download failed or was cancelled).
 * 
 * @param {string|mongoose.Types.ObjectId} userId
 * @param {Date} [date=new Date()]
 * @returns {Promise<{ success: boolean, quota?: object }>}
 */
export async function atomicReleaseReservation(userId, date = new Date()) {
  const quota = await getOrCreateDailyQuota(userId, date);

  if (quota.isUnlimited) {
    await DownloadQuota.updateOne(
      { _id: quota._id, reservedCount: { $gt: 0 } },
      { $inc: { reservedCount: -1 } }
    );
    const updated = await DownloadQuota.findById(quota._id);
    return { success: true, quota: updated };
  }

  const updated = await DownloadQuota.findOneAndUpdate(
    { _id: quota._id, reservedCount: { $gt: 0 } },
    {
      $inc: { reservedCount: -1, remainingCount: 1 },
    },
    { returnDocument: 'after' }
  );

  return { success: true, quota: updated || quota };
}

/**
 * Atomic helper to mark a reserved slot as completed (converts reserved to used).
 * 
 * @param {string|mongoose.Types.ObjectId} userId
 * @param {Date} [date=new Date()]
 * @returns {Promise<{ success: boolean, quota?: object }>}
 */
export async function atomicRecordDownloadCompletion(userId, date = new Date()) {
  const quota = await getOrCreateDailyQuota(userId, date);

  if (quota.isUnlimited) {
    await DownloadQuota.updateOne(
      { _id: quota._id },
      {
        $inc: {
          usedCount: 1,
          reservedCount: quota.reservedCount > 0 ? -1 : 0,
        },
      }
    );
    const updated = await DownloadQuota.findById(quota._id);
    return { success: true, quota: updated };
  }

  const updated = await DownloadQuota.findOneAndUpdate(
    { _id: quota._id },
    {
      $inc: {
        usedCount: 1,
        reservedCount: quota.reservedCount > 0 ? -1 : 0,
      },
    },
    { returnDocument: 'after' }
  );

  return { success: true, quota: updated };
}
