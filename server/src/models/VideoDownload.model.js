import mongoose from 'mongoose';
import { VALID_PLAN_IDS } from '../config/downloadEntitlement.config.js';

const videoDownloadSchema = new mongoose.Schema(
  {
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: [true, 'User reference is required'],
      index: true,
    },
    video: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Video',
      required: [true, 'Video reference is required'],
      index: true,
    },
    subscriptionPlan: {
      type: String,
      required: [true, 'Subscription plan is required'],
      enum: VALID_PLAN_IDS,
      lowercase: true,
      trim: true,
    },
    downloadTimestamp: {
      type: Date,
      default: Date.now,
      index: true,
    },
    status: {
      type: String,
      enum: ['pending', 'processing', 'completed', 'failed', 'interrupted', 'cancelled'],
      default: 'pending',
      index: true,
    },
    fileSize: {
      type: Number,
      default: 0,
      min: 0,
    },
    ipAddress: {
      type: String,
      default: '',
      trim: true,
    },
    userAgent: {
      type: String,
      default: '',
      trim: true,
    },
    deviceInfo: {
      type: mongoose.Schema.Types.Mixed,
      default: {},
    },
    browser: {
      type: String,
      default: '',
      trim: true,
    },
    quotaDate: {
      type: String,
      required: [true, 'quotaDate is required'],
      match: [/^\d{4}-\d{2}-\d{2}$/, 'quotaDate must be in YYYY-MM-DD format'],
      index: true,
    },
    requestId: {
      type: String,
      default: undefined,
      trim: true,
    },
    completedAt: {
      type: Date,
      default: null,
    },
    failureReason: {
      type: String,
      default: null,
      trim: true,
    },
    // Phase 4: Download Session Authorization & Device Binding
    sessionToken: {
      type: String,
      default: null,
    },
    sessionExpiresAt: {
      type: Date,
      default: null,
      index: true,
    },
    registeredDevice: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'RegisteredDevice',
      default: null,
    },
    bytesTransferred: {
      type: Number,
      default: 0,
      min: 0,
    },
    expectedTotalBytes: {
      type: Number,
      default: 0,
      min: 0,
    },
    deliveredRanges: [
      {
        start: { type: Number, required: true },
        end: { type: Number, required: true },
      },
    ],
    isFullStreamDelivered: {
      type: Boolean,
      default: false,
    },
    lastStreamingActivityAt: {
      type: Date,
      default: undefined,
      index: true,
    },
    rangeRequestsCount: {
      type: Number,
      default: 0,
      min: 0,
    },
  },
  {
    timestamps: true,
  }
);

// Compound indexes for performant historical queries, duplicate protection, and audit logging
videoDownloadSchema.index({ user: 1, createdAt: -1 });
videoDownloadSchema.index({ video: 1, createdAt: -1 });
videoDownloadSchema.index({ user: 1, video: 1, createdAt: -1 });
videoDownloadSchema.index({ user: 1, status: 1, createdAt: -1 });
videoDownloadSchema.index({ user: 1, quotaDate: 1 });
videoDownloadSchema.index({ status: 1, createdAt: -1 });
videoDownloadSchema.index({ requestId: 1 }, { unique: true, sparse: true });
videoDownloadSchema.index({ sessionToken: 1 }, { sparse: true });

export default mongoose.model('VideoDownload', videoDownloadSchema);
