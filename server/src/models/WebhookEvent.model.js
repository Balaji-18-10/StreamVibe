/**
 * Razorpay Webhook Event Ledger Model
 * Guarantees strictly once-only, idempotent, and out-of-order-safe processing of gateway webhooks.
 * Stores non-sensitive event metadata, processing status, timestamps, and sanitized error details.
 */

import mongoose from 'mongoose';

const webhookEventSchema = new mongoose.Schema(
  {
    eventId: {
      type: String,
      required: [true, 'Webhook event ID is required'],
      unique: true,
      trim: true,
    },
    provider: {
      type: String,
      enum: ['razorpay'],
      default: 'razorpay',
      lowercase: true,
      trim: true,
    },
    eventType: {
      type: String,
      required: [true, 'Webhook event type is required'],
      trim: true,
      index: true,
    },
    subscriptionId: {
      type: String,
      default: null,
      trim: true,
      index: true,
    },
    paymentId: {
      type: String,
      default: null,
      trim: true,
      index: true,
    },
    eventCreatedAt: {
      type: Date,
      default: null,
      index: true,
    },
    eventCreatedEpoch: {
      type: Number,
      default: 0,
      index: true,
    },
    processingStatus: {
      type: String,
      enum: ['received', 'processing', 'processed', 'ignored_stale', 'retryable', 'failed'],
      default: 'received',
      index: true,
    },
    attempts: {
      type: Number,
      default: 1,
      min: 1,
    },
    maxAttempts: {
      type: Number,
      default: 5,
      min: 1,
    },
    lockedBy: {
      type: String,
      default: null,
      trim: true,
    },
    leaseExpiresAt: {
      type: Date,
      default: null,
      index: true,
    },
    lastAttemptAt: {
      type: Date,
      default: Date.now,
    },
    nextRetryAt: {
      type: Date,
      default: null,
      index: true,
    },
    isPermanentError: {
      type: Boolean,
      default: false,
    },
    processedAt: {
      type: Date,
      default: null,
    },
    errorMessage: {
      type: String,
      default: null,
      trim: true,
      maxlength: 1000,
    },
    signatureVerified: {
      type: Boolean,
      default: false,
    },
    sanitizedEventData: {
      type: mongoose.Schema.Types.Mixed,
      default: null,
    },
    payloadSummary: {
      type: mongoose.Schema.Types.Mixed,
      default: {},
    },
  },
  {
    timestamps: true,
  }
);

// Compound indexes for audit queries, recovery sweeps, and ordering diagnostics
webhookEventSchema.index({ subscriptionId: 1, eventCreatedEpoch: -1 });
webhookEventSchema.index({ processingStatus: 1, createdAt: -1 });
webhookEventSchema.index({ processingStatus: 1, nextRetryAt: 1, leaseExpiresAt: 1 });

export default mongoose.model('WebhookEvent', webhookEventSchema);
