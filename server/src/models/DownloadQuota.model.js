import mongoose from 'mongoose';
import { VALID_PLAN_IDS } from '../config/downloadEntitlement.config.js';

const downloadQuotaSchema = new mongoose.Schema(
  {
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: [true, 'User reference is required'],
      index: true,
    },
    subscriptionPlan: {
      type: String,
      required: [true, 'Subscription plan is required'],
      enum: VALID_PLAN_IDS,
      lowercase: true,
      trim: true,
    },
    dailyLimit: {
      type: Number,
      default: null, // null for unlimited plans (Gold). Never store Infinity.
    },
    isUnlimited: {
      type: Boolean,
      default: false,
      required: true,
    },
    usedCount: {
      type: Number,
      default: 0,
      min: [0, 'usedCount cannot be negative'],
    },
    reservedCount: {
      type: Number,
      default: 0,
      min: [0, 'reservedCount cannot be negative'],
    },
    remainingCount: {
      type: Number,
      default: null, // null for unlimited plans; numeric for limited plans
    },
    quotaDate: {
      type: String,
      required: [true, 'quotaDate is required'],
      match: [/^\d{4}-\d{2}-\d{2}$/, 'quotaDate must be in YYYY-MM-DD format'],
      index: true,
    },
    resetAt: {
      type: Date,
      required: [true, 'resetAt timestamp is required'],
    },
  },
  {
    timestamps: true,
  }
);

// Compound unique index ensuring one quota record per user per quota date
downloadQuotaSchema.index({ user: 1, quotaDate: 1 }, { unique: true });

export default mongoose.model('DownloadQuota', downloadQuotaSchema);
