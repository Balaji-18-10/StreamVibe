import mongoose from 'mongoose';
import { VALID_PLAN_IDS } from '../config/downloadEntitlement.config.js';

/**
 * Checks whether a Razorpay Plan ID is a placeholder or unverified local mock ID.
 * 
 * @param {string} planId 
 * @returns {boolean}
 */
export function isPlaceholderPlanId(planId) {
  if (!planId || typeof planId !== 'string') return false;
  const trimmed = planId.trim();
  return (
    trimmed.startsWith('plan_test_') ||
    trimmed.includes('placeholder') ||
    /^plan_[a-z]+_placeholder$/i.test(trimmed)
  );
}

const userSubscriptionSchema = new mongoose.Schema(
  {
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: [true, 'User reference is required'],
      index: true,
    },
    plan: {
      type: String,
      required: [true, 'Subscription plan is required'],
      enum: VALID_PLAN_IDS,
      default: 'free',
      lowercase: true,
      trim: true,
    },
    status: {
      type: String,
      required: true,
      enum: ['active', 'expired', 'cancelled', 'pending'],
      default: 'active',
      lowercase: true,
      trim: true,
      index: true,
    },
    startDate: {
      type: Date,
      default: Date.now,
      index: true,
    },
    endDate: {
      type: Date,
      index: true,
    },
    autoRenew: {
      type: Boolean,
      default: false,
    },
    paymentId: {
      type: String,
      default: null,
      trim: true,
    },
    // Phase 6: Razorpay Recurring Subscription Integration
    paymentProvider: {
      type: String,
      enum: ['none', 'razorpay', 'manual', 'mock'],
      default: 'none',
      lowercase: true,
      trim: true,
    },
    razorpayPlanId: {
      type: String,
      default: null,
      trim: true,
      validate: {
        validator: function (val) {
          if (!val) return true;
          if (this.paymentProvider === 'razorpay') {
            return !isPlaceholderPlanId(val);
          }
          return true;
        },
        message: 'Subscription creation rejected: Plan ID cannot be a placeholder or unverified test ID: {VALUE}',
      },
    },
    razorpaySubscriptionId: {
      type: String,
      default: null,
      trim: true,
    },
    razorpayCustomerId: {
      type: String,
      default: null,
      trim: true,
    },
    billingInterval: {
      type: String,
      enum: ['monthly', 'yearly', 'daily'],
      default: 'monthly',
      lowercase: true,
      trim: true,
    },
    billingAmount: {
      type: Number,
      default: 0,
      min: 0, // In Paise (e.g. 9900 for ₹99)
    },
    currency: {
      type: String,
      default: 'INR',
      uppercase: true,
      trim: true,
    },
    currentPeriodStart: {
      type: Date,
      default: null,
    },
    currentPeriodEnd: {
      type: Date,
      default: null,
    },
    nextBillingAt: {
      type: Date,
      default: null,
    },
    subscriptionStatus: {
      type: String,
      enum: ['created', 'authenticated', 'active', 'pending', 'halted', 'cancelled', 'completed', 'expired', 'paused'],
      default: 'active',
      lowercase: true,
      trim: true,
      index: true,
    },
    cancelAtCycleEnd: {
      type: Boolean,
      default: false,
    },
    lastPaymentId: {
      type: String,
      default: null,
      trim: true,
    },
    lastWebhookEventId: {
      type: String,
      default: null,
      trim: true,
    },
    lastWebhookEventEpoch: {
      type: Number,
      default: 0,
    },
    lastWebhookEventAt: {
      type: Date,
      default: null,
    },
    verifiedAt: {
      type: Date,
      default: null,
    },
    activatedAt: {
      type: Date,
      default: null,
    },
    cancelledAt: {
      type: Date,
      default: null,
    },
    cancellationRequestedAt: {
      type: Date,
      default: null,
    },
    effectiveExpiryDate: {
      type: Date,
      default: null,
    },
    haltedAt: {
      type: Date,
      default: null,
    },
    completedAt: {
      type: Date,
      default: null,
    },
    lastSuccessfulPaymentAt: {
      type: Date,
      default: null,
    },
    lastFailedPaymentId: {
      type: String,
      default: null,
      trim: true,
    },
    lastFailedPaymentAt: {
      type: Date,
      default: null,
    },
    lastFailureReason: {
      type: String,
      default: null,
      trim: true,
      maxlength: 500,
    },
    renewalAttempts: {
      type: Number,
      default: 0,
      min: 0,
    },
    successfulRenewalCount: {
      type: Number,
      default: 0,
      min: 0,
    },
    lastReconciledAt: {
      type: Date,
      default: null,
    },
    metadata: {
      type: mongoose.Schema.Types.Mixed,
      default: {},
    },
    features: [
      {
        type: String,
        trim: true,
      },
    ],
  },
  {
    timestamps: true,
  }
);

// Reject placeholder plan IDs during subscription creation / saving
userSubscriptionSchema.pre('save', function (next) {
  if (this.paymentProvider === 'razorpay' && this.razorpayPlanId) {
    if (isPlaceholderPlanId(this.razorpayPlanId)) {
      return next(
        new Error(
          `Subscription creation rejected: Plan ID '${this.razorpayPlanId}' is a placeholder or unverified test ID. Genuine Razorpay Plan ID required.`
        )
      );
    }
  }
  next();
});

// Compound indexes for performant lookups and provider reference integrity
userSubscriptionSchema.index({ user: 1, status: 1, startDate: 1, endDate: 1 });
userSubscriptionSchema.index({ razorpaySubscriptionId: 1 }, { sparse: true });
userSubscriptionSchema.index({ user: 1, paymentProvider: 1, createdAt: -1 });
userSubscriptionSchema.index({ paymentProvider: 1, status: 1, nextBillingAt: 1 });
userSubscriptionSchema.index({ paymentProvider: 1, status: 1, endDate: 1 });

export default mongoose.model('UserSubscription', userSubscriptionSchema);
