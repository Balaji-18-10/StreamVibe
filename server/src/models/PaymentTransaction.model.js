/**
 * Payment Transaction Model
 * Tracks all payment events, attempts, captures, and refunds for Razorpay recurring subscriptions.
 * 
 * SECURITY POLICY:
 * NEVER store card numbers (PAN), CVVs, expiration dates, UPI PINs, or bank passwords.
 * Only provider reference tokens (e.g. pay_*, sub_*, order_*) and payment method categories are stored.
 */

import mongoose from 'mongoose';
import { VALID_PLAN_IDS } from '../config/downloadEntitlement.config.js';

const paymentTransactionSchema = new mongoose.Schema(
  {
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: [true, 'User reference is required'],
      index: true,
    },
    subscription: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'UserSubscription',
      default: null,
      index: true,
    },
    plan: {
      type: String,
      required: [true, 'Plan identifier is required'],
      enum: VALID_PLAN_IDS,
      lowercase: true,
      trim: true,
    },
    amount: {
      type: Number,
      required: [true, 'Transaction amount is required'],
      min: [0, 'Amount cannot be negative'],
    },
    currency: {
      type: String,
      default: 'INR',
      uppercase: true,
      trim: true,
    },
    provider: {
      type: String,
      enum: ['razorpay', 'manual', 'mock'],
      default: 'razorpay',
      lowercase: true,
      trim: true,
      index: true,
    },
    // Razorpay external references (pay_*, sub_*, order_*)
    providerPaymentId: {
      type: String,
      default: undefined,
      trim: true,
    },
    providerSubscriptionId: {
      type: String,
      default: undefined,
      trim: true,
      index: true,
    },
    providerOrderId: {
      type: String,
      default: undefined,
      trim: true,
      index: true,
    },
    providerSignature: {
      type: String,
      default: undefined,
      trim: true,
    },
    status: {
      type: String,
      enum: ['created', 'pending', 'authorized', 'captured', 'failed', 'refunded'],
      default: 'created',
      lowercase: true,
      trim: true,
      index: true,
    },
    // Category only (e.g. 'card', 'upi', 'netbanking') - NEVER store sensitive card/credential details
    paymentMethod: {
      type: String,
      default: null,
      trim: true,
    },
    failureReason: {
      type: String,
      default: null,
      trim: true,
    },
    failureCode: {
      type: String,
      default: null,
      trim: true,
    },
    paymentTimestamp: {
      type: Date,
      default: null,
    },
    capturedAt: {
      type: Date,
      default: null,
    },
    refundedAt: {
      type: Date,
      default: null,
    },
    signatureVerified: {
      type: Boolean,
      default: false,
    },
    verifiedAt: {
      type: Date,
      default: null,
    },
    verifiedSignatureHash: {
      type: String,
      default: null,
      trim: true,
    },
    transactionType: {
      type: String,
      enum: ['initial', 'renewal', 'retry', 'refund', 'authorization'],
      default: 'initial',
      lowercase: true,
      trim: true,
    },
    cycleStart: {
      type: Date,
      default: null,
    },
    cycleEnd: {
      type: Date,
      default: null,
    },
    attemptCount: {
      type: Number,
      default: 1,
      min: 1,
    },
    idempotencyKey: {
      type: String,
      default: undefined,
      trim: true,
    },
    metadata: {
      type: mongoose.Schema.Types.Mixed,
      default: {},
    },
  },
  {
    timestamps: true,
  }
);

// Indexes and uniqueness constraints for idempotent processing
paymentTransactionSchema.index({ providerPaymentId: 1 }, { unique: true, sparse: true });
paymentTransactionSchema.index({ idempotencyKey: 1 }, { unique: true, sparse: true });
paymentTransactionSchema.index({ user: 1, createdAt: -1 });
paymentTransactionSchema.index({ providerSubscriptionId: 1, createdAt: -1 });
paymentTransactionSchema.index({ user: 1, status: 1 });

export default mongoose.model('PaymentTransaction', paymentTransactionSchema);
