/**
 * Razorpay Plan Mapping Model
 * Persists created Razorpay Plan IDs in MongoDB to prevent duplicate plan creation across server restarts.
 */

import mongoose from 'mongoose';
import { PAID_PLAN_IDS } from '../config/subscriptionPlans.config.js';

const razorpayPlanMappingSchema = new mongoose.Schema(
  {
    plan: {
      type: String,
      required: [true, 'Plan identifier is required'],
      enum: PAID_PLAN_IDS,
      unique: true,
      lowercase: true,
      trim: true,
    },
    razorpayPlanId: {
      type: String,
      required: [true, 'Razorpay Plan ID is required'],
      trim: true,
      index: true,
    },
    amountInPaise: {
      type: Number,
      required: [true, 'Amount in paise is required'],
      min: 0,
    },
    currency: {
      type: String,
      default: 'INR',
      uppercase: true,
      trim: true,
    },
    billingPeriod: {
      type: String,
      default: 'monthly',
      trim: true,
    },
    billingInterval: {
      type: Number,
      default: 1,
    },
    mode: {
      type: String,
      enum: ['test', 'live'],
      default: 'test',
    },
    isVerified: {
      type: Boolean,
      default: false,
      index: true,
    },
    verifiedAt: {
      type: Date,
      default: null,
    },
    status: {
      type: String,
      enum: ['active', 'inactive', 'deprecated'],
      default: 'active',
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

export default mongoose.model('RazorpayPlanMapping', razorpayPlanMappingSchema);
