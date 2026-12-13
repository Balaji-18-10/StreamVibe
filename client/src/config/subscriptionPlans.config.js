/**
 * StreamVibe Client Centralized Subscription Plans Configuration
 * Exact mirror of backend authoritative pricing, daily download quotas, and billing intervals.
 */

export const SUBSCRIPTION_CURRENCY = 'INR';
export const SUBSCRIPTION_CURRENCY_SYMBOL = '₹';
export const BILLING_PERIOD_MONTHLY = 'monthly';
export const BILLING_INTERVAL_MONTHLY = 1;

export const SUBSCRIPTION_PLANS = Object.freeze({
  free: Object.freeze({
    id: 'free',
    name: 'Free',
    displayName: 'Free Tier',
    price: 0,
    amountInPaise: 0,
    currency: SUBSCRIPTION_CURRENCY,
    currencySymbol: SUBSCRIPTION_CURRENCY_SYMBOL,
    billingPeriod: BILLING_PERIOD_MONTHLY,
    billingInterval: BILLING_INTERVAL_MONTHLY,
    dailyLimit: 1,
    isUnlimited: false,
    tagline: 'Basic access to video downloads',
    description: '1 video download per day for standard offline watching',
    badgeText: 'Default',
    isPopular: false,
    colorScheme: {
      badge: 'bg-sv-subtle text-sv-text-secondary border-sv-border',
      border: 'border-sv-border hover:border-sv-border-hover',
      accent: 'text-sv-text-secondary',
      buttonVariant: 'outline',
      highlightGlow: '',
    },
    features: [
      '1 video download per day',
      'Standard 720p resolution',
      'Download history & management',
      '24-hour redownload grace window',
      'Standard download speeds',
    ],
  }),
  bronze: Object.freeze({
    id: 'bronze',
    name: 'Bronze',
    displayName: 'Bronze Plan',
    price: 99,
    amountInPaise: 9900,
    currency: SUBSCRIPTION_CURRENCY,
    currencySymbol: SUBSCRIPTION_CURRENCY_SYMBOL,
    billingPeriod: BILLING_PERIOD_MONTHLY,
    billingInterval: BILLING_INTERVAL_MONTHLY,
    dailyLimit: 10,
    isUnlimited: false,
    tagline: 'Perfect for casual daily offline viewing',
    description: '10 video downloads every day at just ₹99/month',
    badgeText: 'Essential',
    isPopular: false,
    colorScheme: {
      badge: 'bg-amber-500/15 text-amber-800 dark:text-amber-300 border-amber-500/30',
      border: 'border-amber-500/30 hover:border-amber-500/60',
      accent: 'text-amber-700 dark:text-amber-400',
      buttonVariant: 'secondary',
      highlightGlow: 'hover:shadow-amber-500/10',
    },
    features: [
      '10 video downloads per day',
      'High Definition 1080p downloads',
      'Resume interrupted downloads',
      'Multiple registered devices',
      'Fast download speeds',
      'Cancel anytime',
    ],
  }),
  silver: Object.freeze({
    id: 'silver',
    name: 'Silver',
    displayName: 'Silver Plan',
    price: 199,
    amountInPaise: 19900,
    currency: SUBSCRIPTION_CURRENCY,
    currencySymbol: SUBSCRIPTION_CURRENCY_SYMBOL,
    billingPeriod: BILLING_PERIOD_MONTHLY,
    billingInterval: BILLING_INTERVAL_MONTHLY,
    dailyLimit: 50,
    isUnlimited: false,
    tagline: 'Best value for frequent binge downloaders',
    description: '50 video downloads every day at ₹199/month',
    badgeText: 'Most Popular',
    isPopular: true,
    colorScheme: {
      badge: 'bg-slate-500/15 text-slate-700 dark:text-slate-200 border-slate-400/40',
      border: 'border-slate-400/50 hover:border-slate-500',
      accent: 'text-slate-700 dark:text-slate-100',
      buttonVariant: 'primary',
      highlightGlow: 'hover:shadow-slate-500/15 ring-1 ring-slate-400/30',
    },
    features: [
      '50 video downloads per day',
      'Full HD & 4K video downloads',
      'Priority streaming & download bandwidth',
      'Seamless multi-device synchronization',
      'Automatic interrupted stream recovery',
      'Ad-free download experience',
      'Cancel anytime',
    ],
  }),
  gold: Object.freeze({
    id: 'gold',
    name: 'Gold',
    displayName: 'Gold Plan',
    price: 299,
    amountInPaise: 29900,
    currency: SUBSCRIPTION_CURRENCY,
    currencySymbol: SUBSCRIPTION_CURRENCY_SYMBOL,
    billingPeriod: BILLING_PERIOD_MONTHLY,
    billingInterval: BILLING_INTERVAL_MONTHLY,
    dailyLimit: null, // Gold is strictly unlimited; dailyLimit is null (never Infinity)
    isUnlimited: true,
    tagline: 'Ultimate power user experience with no limits',
    description: 'Unlimited video downloads every day at ₹299/month',
    badgeText: 'Ultimate',
    isPopular: false,
    colorScheme: {
      badge: 'bg-yellow-500/15 text-yellow-800 dark:text-yellow-300 border-yellow-500/30',
      border: 'border-yellow-500/40 hover:border-yellow-500',
      accent: 'text-yellow-700 dark:text-yellow-400',
      buttonVariant: 'primary',
      highlightGlow: 'hover:shadow-yellow-500/20 ring-1 ring-yellow-500/30',
    },
    features: [
      'Unlimited video downloads daily',
      'Ultra HD, 4K & HDR quality',
      'Dedicated high-speed CDN pipelines',
      'Multi-range accelerated downloading',
      'Unlimited registered devices',
      'Early access to new features',
      'VIP Priority Support',
      'Cancel anytime',
    ],
  }),
});

export const VALID_PLAN_IDS = Object.freeze(Object.keys(SUBSCRIPTION_PLANS));
export const PAID_PLAN_IDS = Object.freeze(VALID_PLAN_IDS.filter((id) => id !== 'free'));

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
