/**
 * Centralized Subscription Plans & Pricing Configuration
 * Authoritative plan definitions, pricing in INR / paise, and recurring billing parameters for StreamVibe.
 */

export const SUBSCRIPTION_CURRENCY = 'INR';
export const BILLING_PERIOD_MONTHLY = 'monthly';
export const BILLING_INTERVAL_MONTHLY = 1;

export const SUBSCRIPTION_PLANS = Object.freeze({
  free: Object.freeze({
    id: 'free',
    name: 'Free',
    price: 0, // In INR (₹)
    amountInPaise: 0, // In Paise (0)
    currency: SUBSCRIPTION_CURRENCY,
    billingPeriod: BILLING_PERIOD_MONTHLY,
    billingInterval: BILLING_INTERVAL_MONTHLY,
    dailyLimit: 1,
    isUnlimited: false,
    description: 'Free Tier - 1 video download per day',
  }),
  bronze: Object.freeze({
    id: 'bronze',
    name: 'Bronze',
    price: 99, // In INR (₹99)
    amountInPaise: 9900, // In Paise (9900)
    currency: SUBSCRIPTION_CURRENCY,
    billingPeriod: BILLING_PERIOD_MONTHLY,
    billingInterval: BILLING_INTERVAL_MONTHLY,
    dailyLimit: 10,
    isUnlimited: false,
    description: 'Bronze Tier - 10 video downloads per day for ₹99/month',
  }),
  silver: Object.freeze({
    id: 'silver',
    name: 'Silver',
    price: 199, // In INR (₹199)
    amountInPaise: 19900, // In Paise (19900)
    currency: SUBSCRIPTION_CURRENCY,
    billingPeriod: BILLING_PERIOD_MONTHLY,
    billingInterval: BILLING_INTERVAL_MONTHLY,
    dailyLimit: 50,
    isUnlimited: false,
    description: 'Silver Tier - 50 video downloads per day for ₹199/month',
  }),
  gold: Object.freeze({
    id: 'gold',
    name: 'Gold',
    price: 299, // In INR (₹299)
    amountInPaise: 29900, // In Paise (29900)
    currency: SUBSCRIPTION_CURRENCY,
    billingPeriod: BILLING_PERIOD_MONTHLY,
    billingInterval: BILLING_INTERVAL_MONTHLY,
    dailyLimit: null, // Gold is strictly unlimited; NEVER store JavaScript Infinity
    isUnlimited: true,
    description: 'Gold Tier - Unlimited video downloads per day for ₹299/month',
  }),
});

export const VALID_PLAN_IDS = Object.freeze(Object.keys(SUBSCRIPTION_PLANS));
export const PAID_PLAN_IDS = Object.freeze(
  VALID_PLAN_IDS.filter((id) => id !== 'free')
);

/**
 * Normalizes any plan string into a valid plan ID.
 * Defaults to 'free' if input is invalid or unrecognized.
 * 
 * @param {string} planInput 
 * @returns {'free' | 'bronze' | 'silver' | 'gold'}
 */
export function normalizePlan(planInput) {
  if (!planInput || typeof planInput !== 'string') {
    return 'free';
  }
  const clean = planInput.trim().toLowerCase();
  if (SUBSCRIPTION_PLANS[clean]) {
    return clean;
  }
  return 'free';
}

/**
 * Retrieves the configuration for a given plan.
 * 
 * @param {string} planInput 
 * @returns {typeof SUBSCRIPTION_PLANS['free']}
 */
export function getSubscriptionPlan(planInput) {
  const planKey = normalizePlan(planInput);
  return SUBSCRIPTION_PLANS[planKey];
}

/**
 * Checks if a given plan ID is a paid subscription tier.
 * 
 * @param {string} planInput 
 * @returns {boolean}
 */
export function isPaidPlan(planInput) {
  const planKey = normalizePlan(planInput);
  return planKey !== 'free';
}

/**
 * Returns the exact price in paise for a plan (authoritative backend calculation).
 * 
 * @param {string} planInput 
 * @returns {number}
 */
export function getPlanAmountInPaise(planInput) {
  const plan = getSubscriptionPlan(planInput);
  return plan.amountInPaise;
}
