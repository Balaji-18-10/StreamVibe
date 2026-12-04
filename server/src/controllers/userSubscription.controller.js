/**
 * User Subscription Controller
 * Handles user subscription creation, checkout sessions, and tier management.
 */

import {
  createRazorpaySubscription,
  cancelUserSubscription,
  getUserSubscriptionHistory,
} from '../services/razorpaySubscription.service.js';
import {
  verifyCheckoutPayment,
  getUserSubscriptionSummary,
} from '../services/razorpayVerification.service.js';
import { runSubscriptionReconciliation } from '../services/subscriptionReconciliation.service.js';
import { recoverRetryableWebhookEvents } from '../services/razorpayWebhook.service.js';
import logger from '../utils/logger.js';

/**
 * POST /api/v1/subscriptions/create
 * Creates a recurring Razorpay subscription checkout session for an authenticated user.
 */
export async function createSubscription(req, res, next) {
  try {
    if (!req.user || !req.user._id) {
      return res.status(401).json({
        success: false,
        message: 'Authentication required to create a subscription.',
        code: 'UNAUTHENTICATED',
      });
    }

    const { plan } = req.body || {};
    if (!plan) {
      return res.status(400).json({
        success: false,
        message: 'Subscription plan is required (bronze, silver, or gold).',
        code: 'PLAN_REQUIRED',
      });
    }

    // Optional client idempotency key
    const idempotencyKey =
      req.headers['idempotency-key'] ||
      req.headers['x-idempotency-key'] ||
      req.body.idempotencyKey;

    const result = await createRazorpaySubscription(req.user._id, plan, {
      idempotencyKey,
    });

    const statusCode = result.isExisting ? 200 : 201;

    return res.status(statusCode).json({
      success: true,
      message: result.isExisting
        ? 'Existing pending subscription checkout session retrieved.'
        : 'Subscription checkout session created successfully.',
      data: result,
    });
  } catch (err) {
    logger.warn(`[UserSubscriptionController] Error creating subscription: ${err.message}`);

    const statusCode = err.statusCode || 500;
    return res.status(statusCode).json({
      success: false,
      message: err.message || 'An error occurred while creating subscription session.',
      code: err.code || 'SUBSCRIPTION_CREATION_FAILED',
      ...(err.details ? { details: err.details } : {}),
    });
  }
}

/**
 * POST /api/v1/subscriptions/verify-payment
 * Verifies Razorpay Subscriptions Checkout HMAC-SHA256 signature, inspects gateway state,
 * records verification in MongoDB, and activates entitlements ONLY if payment is captured and subscription is active.
 */
export async function verifySubscriptionPayment(req, res) {
  try {
    if (!req.user || !req.user._id) {
      return res.status(401).json({
        success: false,
        message: 'Authentication required to verify payment.',
        code: 'UNAUTHENTICATED',
      });
    }

    const { razorpay_payment_id, razorpay_subscription_id, razorpay_signature } = req.body || {};

    const result = await verifyCheckoutPayment(req.user._id, {
      razorpay_payment_id,
      razorpay_subscription_id,
      razorpay_signature,
    });

    return res.status(200).json({
      success: true,
      message: result.message,
      data: result,
    });
  } catch (err) {
    logger.warn(`[UserSubscriptionController] Payment verification rejected: ${err.message}`);

    const statusCode = err.statusCode || 500;
    return res.status(statusCode).json({
      success: false,
      message: err.message || 'Failed to verify subscription payment.',
      code: err.code || 'PAYMENT_VERIFICATION_FAILED',
      ...(err.details ? { details: err.details } : {}),
    });
  }
}

/**
 * GET /api/v1/subscriptions/me/subscription
 * Returns the authenticated user's authoritative subscription status and download entitlement.
 */
export async function getMySubscription(req, res) {
  try {
    if (!req.user || !req.user._id) {
      return res.status(401).json({
        success: false,
        message: 'Authentication required.',
        code: 'UNAUTHENTICATED',
      });
    }

    const summary = await getUserSubscriptionSummary(req.user._id);
    return res.status(200).json({
      success: true,
      data: summary,
    });
  } catch (err) {
    logger.warn(`[UserSubscriptionController] Error fetching subscription summary: ${err.message}`);
    return res.status(err.statusCode || 500).json({
      success: false,
      message: err.message || 'Failed to fetch subscription summary.',
      code: err.code || 'SUBSCRIPTION_STATUS_FAILED',
    });
  }
}

/**
 * POST /api/v1/subscriptions/cancel
 * Cancels the authenticated user's recurring Razorpay subscription
 * (at billing-period end by default, or immediately when requested).
 */
export async function cancelSubscription(req, res) {
  try {
    if (!req.user || !req.user._id) {
      return res.status(401).json({
        success: false,
        message: 'Authentication required to cancel subscription.',
        code: 'UNAUTHENTICATED',
      });
    }

    const { subscriptionId, cancelAtCycleEnd, immediate, reason } = req.body || {};

    const result = await cancelUserSubscription(req.user._id, {
      subscriptionId,
      cancelAtCycleEnd,
      immediate,
      reason,
    });

    return res.status(200).json({
      success: true,
      message: result.message,
      data: result,
    });
  } catch (err) {
    logger.warn(`[UserSubscriptionController] Subscription cancellation error: ${err.message}`);
    return res.status(err.statusCode || 500).json({
      success: false,
      message: err.message || 'Failed to cancel subscription.',
      code: err.code || 'SUBSCRIPTION_CANCELLATION_FAILED',
    });
  }
}

/**
 * GET /api/v1/subscriptions/history
 * Returns paginated subscription and payment transaction history for the authenticated user.
 */
export async function getSubscriptionHistory(req, res) {
  try {
    if (!req.user || !req.user._id) {
      return res.status(401).json({
        success: false,
        message: 'Authentication required.',
        code: 'UNAUTHENTICATED',
      });
    }

    const history = await getUserSubscriptionHistory(req.user._id, req.query || {});
    return res.status(200).json({
      success: true,
      data: history,
    });
  } catch (err) {
    logger.warn(`[UserSubscriptionController] Error fetching subscription history: ${err.message}`);
    return res.status(err.statusCode || 500).json({
      success: false,
      message: err.message || 'Failed to fetch subscription history.',
      code: err.code || 'SUBSCRIPTION_HISTORY_FAILED',
    });
  }
}

/**
 * POST /api/v1/admin/subscriptions/reconcile (also guarded at /subscriptions/reconcile)
 * Admin-only manual trigger for distributed subscription reconciliation.
 */
export async function triggerSubscriptionReconciliation(req, res) {
  try {
    if (!req.user || req.user.role !== 'admin') {
      return res.status(403).json({
        success: false,
        message: 'Forbidden: Admin authorization required for subscription reconciliation.',
        code: 'FORBIDDEN_ADMIN_ONLY',
      });
    }

    const batchSize = Math.min(100, Math.max(1, parseInt(req.body?.batchSize, 10) || 50));
    const stats = await runSubscriptionReconciliation({ batchSize });

    return res.status(200).json({
      success: true,
      message: stats.skipped
        ? `Reconciliation skipped: ${stats.reason}`
        : 'Subscription reconciliation sweep completed.',
      data: stats,
    });
  } catch (err) {
    logger.error(`[AdminSubscriptionController] Reconciliation trigger failed: ${err.message}`);
    return res.status(500).json({
      success: false,
      message: 'Failed to execute subscription reconciliation.',
      code: 'RECONCILIATION_FAILED',
    });
  }
}

/**
 * POST /api/v1/admin/webhooks/recover
 * Admin-only trigger to recover retryable or expired-lease webhook events.
 */
export async function triggerWebhookRecovery(req, res) {
  try {
    if (!req.user || req.user.role !== 'admin') {
      return res.status(403).json({
        success: false,
        message: 'Forbidden: Admin authorization required for webhook recovery.',
        code: 'FORBIDDEN_ADMIN_ONLY',
      });
    }

    const batchSize = Math.min(100, Math.max(1, parseInt(req.body?.batchSize, 10) || 25));
    const stats = await recoverRetryableWebhookEvents({ batchSize });

    return res.status(200).json({
      success: true,
      message: stats.skipped
        ? `Webhook recovery skipped: ${stats.reason}`
        : 'Webhook recovery sweep completed.',
      data: stats,
    });
  } catch (err) {
    logger.error(`[AdminSubscriptionController] Webhook recovery failed: ${err.message}`);
    return res.status(500).json({
      success: false,
      message: 'Failed to execute webhook recovery.',
      code: 'WEBHOOK_RECOVERY_FAILED',
    });
  }
}
