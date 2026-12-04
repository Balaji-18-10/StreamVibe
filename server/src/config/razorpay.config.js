/**
 * Razorpay Payment Gateway & Subscriptions Configuration
 * Centralized, secure environment configuration and client initialization.
 */

import Razorpay from 'razorpay';
import logger from '../utils/logger.js';

let razorpayClientInstance = null;

/**
 * Validates and retrieves the sanitized Razorpay configuration from process.env.
 * Never leaks secret keys or webhooks in logs or external interfaces.
 * 
 * @returns {{
 *   keyId: string,
 *   keySecret: string,
 *   webhookSecret: string,
 *   mode: 'test' | 'live',
 *   isConfigured: boolean,
 *   missingFields: string[]
 * }}
 */
export function getRazorpayConfig() {
  const keyId = (process.env.RAZORPAY_KEY_ID || '').trim();
  const keySecret = (process.env.RAZORPAY_KEY_SECRET || '').trim();
  const webhookSecret = (process.env.RAZORPAY_WEBHOOK_SECRET || '').trim();
  const mode = (process.env.RAZORPAY_MODE || 'test').trim().toLowerCase() === 'live' ? 'live' : 'test';

  const missingFields = [];
  if (!keyId) missingFields.push('RAZORPAY_KEY_ID');
  if (!keySecret) missingFields.push('RAZORPAY_KEY_SECRET');

  const isConfigured = missingFields.length === 0;

  return {
    keyId,
    keySecret,
    webhookSecret,
    mode,
    isConfigured,
    missingFields,
  };
}

/**
 * Validates whether Razorpay credentials are fully configured in the environment.
 * 
 * @returns {{ valid: boolean, missing: string[] }}
 */
export function validateRazorpayConfig() {
  const config = getRazorpayConfig();
  return {
    valid: config.isConfigured,
    missing: config.missingFields,
    mode: config.mode,
  };
}

/**
 * Returns a cached or newly initialized instance of the official Razorpay SDK.
 * Fails safely with a clear configuration error if credentials are missing or invalid.
 * 
 * @param {boolean} [forceRefresh=false]
 * @returns {Razorpay}
 * @throws {Error} If credentials are not configured
 */
export function getRazorpayInstance(forceRefresh = false) {
  if (razorpayClientInstance && !forceRefresh) {
    return razorpayClientInstance;
  }

  const { keyId, keySecret, isConfigured, missingFields, mode } = getRazorpayConfig();

  if (!isConfigured) {
    const error = new Error(
      `Razorpay payment gateway is not configured. Missing required environment variables: ${missingFields.join(', ')}.`
    );
    error.statusCode = 503;
    error.code = 'RAZORPAY_NOT_CONFIGURED';
    throw error;
  }

  try {
    razorpayClientInstance = new Razorpay({
      key_id: keyId,
      key_secret: keySecret,
    });

    // Enforce finite socket/request timeout so hung connections cannot stall Node workers
    if (razorpayClientInstance?.api?.rq?.defaults) {
      razorpayClientInstance.api.rq.defaults.timeout =
        parseInt(process.env.RAZORPAY_API_TIMEOUT_MS, 10) || 15000;
    }

    logger.info(`[Razorpay] Client initialized successfully in ${mode.toUpperCase()} mode.`);
    return razorpayClientInstance;
  } catch (err) {
    const sanitizedError = new Error(`Failed to initialize Razorpay SDK: ${err.message}`);
    sanitizedError.statusCode = 500;
    throw sanitizedError;
  }
}

/**
 * Returns safe public gateway details suitable for frontend clients.
 * NEVER exposes key_secret or webhook_secret!
 * 
 * @returns {{ keyId: string, mode: string, isAvailable: boolean, currency: string }}
 */
export function getPublicRazorpayConfig() {
  const config = getRazorpayConfig();
  return {
    keyId: config.keyId,
    mode: config.mode,
    isAvailable: config.isConfigured,
    currency: 'INR',
  };
}

/**
 * Safely formats any Razorpay SDK or API error into a clear, diagnostic message.
 * Extracts status codes, error descriptions, and codes without ever exposing secrets.
 * Ensures the result is NEVER undefined or empty.
 * 
 * @param {any} err 
 * @returns {string}
 */
export function formatRazorpayError(err) {
  if (!err) {
    return 'Unknown Razorpay error (empty error object)';
  }

  // Handle plain string errors
  if (typeof err === 'string') {
    return err;
  }

  // Detect Razorpay SDK network failure bug: normalizeError tries err.response.status
  if (
    err instanceof TypeError &&
    err.message &&
    err.message.includes("Cannot read properties of undefined (reading 'status')")
  ) {
    return 'Network/Connectivity failure: unable to connect to api.razorpay.com (check internet connection or proxy/sandbox boundaries)';
  }

  const statusCode = err.statusCode || err.status || err.response?.status;
  const rawError = err.error || err.response?.data?.error;

  let errorCode = '';
  let errorDescription = '';

  if (typeof rawError === 'string') {
    errorDescription = rawError;
  } else if (rawError && typeof rawError === 'object') {
    errorCode = rawError.code || '';
    errorDescription = rawError.description || rawError.message || JSON.stringify(rawError);
  } else if (err.message) {
    errorDescription = err.message;
  } else {
    try {
      errorDescription = JSON.stringify(err);
    } catch {
      errorDescription = String(err);
    }
  }

  const parts = [];
  if (statusCode) parts.push(`HTTP ${statusCode}`);
  if (errorCode) parts.push(`[${errorCode}]`);
  if (errorDescription) parts.push(errorDescription);

  return parts.length > 0 ? parts.join(' - ') : 'Unspecified Razorpay error';
}

/**
 * Normalizes any Razorpay error or plain object into a standard Error instance.
 * Guarantees that .message is always a descriptive string and never undefined.
 * 
 * @param {any} err 
 * @param {string} [fallbackMessage='Razorpay operation failed']
 * @returns {Error}
 */
export function toRazorpayError(err, fallbackMessage = 'Razorpay operation failed') {
  if (err instanceof Error && err.message && !err.message.includes("Cannot read properties of undefined")) {
    return err;
  }

  const formattedMsg = formatRazorpayError(err) || fallbackMessage;
  const normalized = new Error(formattedMsg);

  if (err && typeof err === 'object') {
    normalized.statusCode = err.statusCode || err.status || err.response?.status || 500;
    normalized.error = err.error || err.response?.data?.error;
    normalized.code = err.code || (err.error && err.error.code);
  }

  return normalized;
}

/**
 * Performs a safe connectivity and authorization diagnostic check against Razorpay API.
 * Distinguishes between:
 * 1. Valid API credentials (verified against Orders/Customers API).
 * 2. Subscriptions product activation (verified against Plans API).
 * 
 * @returns {Promise<{
 *   isConfigured: boolean,
 *   authValid: boolean,
 *   subscriptionsActive: boolean,
 *   mode: string,
 *   message: string,
 *   details: object
 * }>}
 */
export async function testRazorpayConnection() {
  const config = getRazorpayConfig();
  if (!config.isConfigured) {
    return {
      isConfigured: false,
      authValid: false,
      subscriptionsActive: false,
      mode: config.mode,
      message: 'Razorpay credentials not configured in environment variables.',
      details: { missingFields: config.missingFields },
    };
  }

  const authHeader = 'Basic ' + Buffer.from(`${config.keyId}:${config.keySecret}`).toString('base64');

  let authValid = false;
  let subscriptionsActive = false;
  let testError = null;

  try {
    // 1. Check basic authentication with standard API (customers)
    const baseRes = await fetch('https://api.razorpay.com/v1/customers?count=1', {
      headers: { Authorization: authHeader },
    });

    if (baseRes.status === 200) {
      authValid = true;
    } else if (baseRes.status === 401) {
      return {
        isConfigured: true,
        authValid: false,
        subscriptionsActive: false,
        mode: config.mode,
        message: 'Razorpay API credentials rejected (HTTP 401 Unauthorized). Verify RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET in server/.env.',
        details: { statusCode: 401 },
      };
    }

    // 2. Check Subscriptions / Plans API access
    const plansRes = await fetch('https://api.razorpay.com/v1/plans?count=1', {
      headers: { Authorization: authHeader },
    });

    if (plansRes.status === 200) {
      subscriptionsActive = true;
    } else if (plansRes.status === 401) {
      subscriptionsActive = false;
    }

    return {
      isConfigured: true,
      authValid,
      subscriptionsActive,
      mode: config.mode,
      message: subscriptionsActive
        ? 'Razorpay API credentials verified and Subscriptions product is active.'
        : 'Razorpay API credentials verified for payments, but Subscriptions product is not yet active on this merchant account.',
      details: {
        customersStatus: baseRes.status,
        plansStatus: plansRes.status,
      },
    };
  } catch (err) {
    testError = err;
    return {
      isConfigured: true,
      authValid: false,
      subscriptionsActive: false,
      mode: config.mode,
      message: `Failed to connect to Razorpay API: ${formatRazorpayError(err)}`,
      details: { error: formatRazorpayError(err) },
    };
  }
}
