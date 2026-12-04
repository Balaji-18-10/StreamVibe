/**
 * Subscription Download Entitlement Configuration
 * Centralized daily download limits and plan definitions for StreamVibe
 */

export const APP_TIMEZONE = 'Asia/Kolkata';

// Phase 2: Duplicate download protection window (default: 24 hours)
export const DUPLICATE_PROTECTION_HOURS = parseInt(process.env.DOWNLOAD_DUPLICATE_HOURS, 10) || 24;

// Phase 2: Maximum reservation lifetime before considered abandoned (default: 60 minutes)
export const RESERVATION_EXPIRY_MINUTES = parseInt(process.env.DOWNLOAD_RESERVATION_EXPIRY_MINUTES, 10) || 60;

// Supported & restricted video sources for downloading
export const ALLOWED_DOWNLOAD_SOURCES = Object.freeze(['cloudinary', 'shorts']);
export const RESTRICTED_DOWNLOAD_SOURCES = Object.freeze(['youtube']);

// Phase 4: Download Session Expiry (default: 15 minutes)
export const DOWNLOAD_SESSION_EXPIRY_MINUTES = parseInt(process.env.DOWNLOAD_SESSION_EXPIRY_MINUTES, 10) || 15;

// Phase 4: Rate Limiting & Anti-Abuse Parameters
export const DOWNLOAD_RATE_LIMIT = Object.freeze({
  rapidIntervalMs: 500, // 500ms between consecutive download requests
  windowMs: 60 * 1000, // 1 minute sliding window
  maxRequestsPerMinute: 10, // Max 10 requests per minute
  maxParallelActive: 5, // Max 5 active pending/processing downloads simultaneously
  cooldownPenaltyMs: 15 * 1000, // 15 seconds progressive cooldown
  rangeBurstLimit: 60, // Max range requests per 10s window
});

// Phase 6: Centralized Subscription Plans & Razorpay Pricing Integration
export {
  SUBSCRIPTION_CURRENCY,
  BILLING_PERIOD_MONTHLY,
  BILLING_INTERVAL_MONTHLY,
  SUBSCRIPTION_PLANS,
  VALID_PLAN_IDS,
  PAID_PLAN_IDS,
  normalizePlan,
  getSubscriptionPlan,
  isPaidPlan,
  getPlanAmountInPaise,
  getSubscriptionPlan as getPlanLimits,
} from './subscriptionPlans.config.js';
