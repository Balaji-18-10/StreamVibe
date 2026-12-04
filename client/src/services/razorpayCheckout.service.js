/**
 * Razorpay Checkout.js Integration Service for Recurring Subscriptions
 * 
 * Provides:
 * 1. Safe on-demand loading of the official Razorpay Checkout.js library.
 * 2. Proper subscription checkout options construction using backend-generated subscriptionId.
 * 3. Event handlers for payment authorization, modal dismissal, and failure.
 * 4. Single-instance protection to prevent duplicate checkout modal launches.
 */

const RAZORPAY_SCRIPT_SRC = 'https://checkout.razorpay.com/v1/checkout.js';

let scriptLoadingPromise = null;
let activeCheckoutInstance = null;

/**
 * Loads the official Razorpay Checkout.js script on-demand safely.
 * Returns a Promise that resolves when window.Razorpay is available.
 * 
 * @returns {Promise<boolean>}
 */
export function loadRazorpayCheckout() {
  if (typeof window === 'undefined') {
    return Promise.reject(new Error('Razorpay Checkout can only be loaded in a browser environment.'));
  }

  // Already loaded and available globally
  if (window.Razorpay) {
    return Promise.resolve(true);
  }

  // If already loading, return the existing loading promise
  if (scriptLoadingPromise) {
    return scriptLoadingPromise;
  }

  scriptLoadingPromise = new Promise((resolve, reject) => {
    // Check if script tag is already in DOM
    const existingScript = document.querySelector(`script[src="${RAZORPAY_SCRIPT_SRC}"]`);
    if (existingScript) {
      existingScript.addEventListener('load', () => resolve(true));
      existingScript.addEventListener('error', () => {
        scriptLoadingPromise = null;
        reject(new Error('Failed to load Razorpay Checkout script from CDN.'));
      });
      return;
    }

    const script = document.createElement('script');
    script.src = RAZORPAY_SCRIPT_SRC;
    script.async = true;
    script.crossOrigin = 'anonymous';

    script.onload = () => {
      resolve(true);
    };

    script.onerror = () => {
      scriptLoadingPromise = null;
      if (script.parentNode) {
        script.parentNode.removeChild(script);
      }
      reject(new Error('Failed to load Razorpay Checkout script. Please check your internet connection or ad-blocker.'));
    };

    document.body.appendChild(script);
  });

  return scriptLoadingPromise;
}

/**
 * Builds the authoritative options object for recurring subscription checkout.
 * 
 * @param {Object} checkoutData Backend response from POST /api/v1/subscriptions/create
 * @param {string} checkoutData.subscriptionId Razorpay subscription ID (sub_*)
 * @param {string} checkoutData.keyId Razorpay public Key ID (rzp_test_*)
 * @param {string} checkoutData.plan Plan identifier
 * @param {string} [checkoutData.planName] Human-readable plan name
 * @param {number} [checkoutData.amount] Monthly amount in paise
 * @param {Object} user Authenticated user details
 * @param {Object} callbacks Event callbacks (onSuccess, onDismiss, onFailure)
 * @returns {Object} Razorpay options
 */
export function buildRazorpaySubscriptionOptions(checkoutData, user = {}, callbacks = {}) {
  if (!checkoutData?.subscriptionId) {
    throw new Error('A valid backend subscriptionId (sub_*) is required for subscription checkout.');
  }

  if (!checkoutData?.keyId) {
    throw new Error('A valid Razorpay public Key ID is required for checkout.');
  }

  const {
    subscriptionId,
    keyId,
    planName = 'StreamVibe Plan',
    plan = 'premium',
  } = checkoutData;

  const {
    onSuccess = () => {},
    onDismiss = () => {},
    onFailure = () => {},
  } = callbacks;

  return {
    key: keyId,
    subscription_id: subscriptionId, // Crucial: must be subscription_id, NEVER order_id
    name: 'StreamVibe',
    description: `${planName} Recurring Monthly Subscription`,
    image: '/favicon.ico',
    theme: {
      color: '#FF3038',
      backdrop_color: '#0B0B0F',
    },
    prefill: {
      name: user.displayName || user.username || '',
      email: user.email || '',
      contact: user.phoneNumber || user.phone || '',
    },
    notes: {
      platform: 'StreamVibe Web',
      planTier: plan,
      userId: user._id || user.id || '',
    },
    modal: {
      ondismiss: () => {
        activeCheckoutInstance = null;
        onDismiss();
      },
      escape: true,
      backdropclose: false,
      confirm_close: true,
    },
    handler: (response) => {
      activeCheckoutInstance = null;
      // response contains:
      // - razorpay_payment_id
      // - razorpay_subscription_id
      // - razorpay_signature
      onSuccess(response);
    },
  };
}

/**
 * Launches the Razorpay recurring subscription checkout modal.
 * Prevents concurrent checkout instances and manages the full modal lifecycle.
 * 
 * @param {Object} checkoutData Backend response from POST /api/v1/subscriptions/create
 * @param {Object} user Authenticated user details
 * @param {Object} callbacks Event callbacks
 * @returns {Promise<{ instance: any, close: Function }>}
 */
export async function openRazorpaySubscriptionCheckout(checkoutData, user = {}, callbacks = {}) {
  // Prevent duplicate instances if already open
  if (activeCheckoutInstance) {
    console.warn('[Razorpay] A checkout modal is already active. Ignoring duplicate open request.');
    return { instance: activeCheckoutInstance, close: () => activeCheckoutInstance?.close() };
  }

  // Ensure Checkout.js is loaded
  await loadRazorpayCheckout();

  if (!window.Razorpay) {
    throw new Error('Razorpay Checkout SDK is unavailable on window object.');
  }

  const options = buildRazorpaySubscriptionOptions(checkoutData, user, {
    ...callbacks,
    onDismiss: () => {
      activeCheckoutInstance = null;
      callbacks.onDismiss?.();
    },
    onSuccess: (resp) => {
      activeCheckoutInstance = null;
      callbacks.onSuccess?.(resp);
    },
  });

  const rzp = new window.Razorpay(options);
  activeCheckoutInstance = rzp;

  if (callbacks.onFailure) {
    rzp.on('payment.failed', (errResponse) => {
      activeCheckoutInstance = null;
      callbacks.onFailure(errResponse?.error || errResponse);
    });
  }

  rzp.open();

  return {
    instance: rzp,
    close: () => {
      try {
        rzp.close();
      } catch {
        // Safe dismissal
      } finally {
        activeCheckoutInstance = null;
      }
    },
  };
}

/**
 * Checks if a checkout modal is currently active.
 * 
 * @returns {boolean}
 */
export function isCheckoutActive() {
  return activeCheckoutInstance !== null;
}
