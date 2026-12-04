/**
 * Razorpay API Resilience Service
 * Provides bounded request timeouts, transient/429 backoff retries for idempotent reads,
 * and state-inspection recovery for uncertain create/cancel timeouts without duplicate side effects.
 */

import { toRazorpayError, formatRazorpayError } from '../config/razorpay.config.js';
import logger from '../utils/logger.js';

export const DEFAULT_GATEWAY_TIMEOUT_MS =
  parseInt(process.env.RAZORPAY_API_TIMEOUT_MS, 10) || 15000;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Wraps an async gateway call in a strict bounded timeout.
 *
 * @template T
 * @param {() => Promise<T>} fn
 * @param {number} [timeoutMs]
 * @param {string} [operationName]
 * @returns {Promise<T>}
 */
export async function executeWithGatewayTimeout(
  fn,
  timeoutMs = DEFAULT_GATEWAY_TIMEOUT_MS,
  operationName = 'Razorpay API'
) {
  const effectiveTimeout = Math.max(50, Number(timeoutMs) || DEFAULT_GATEWAY_TIMEOUT_MS);
  let timerId;

  const timeoutPromise = new Promise((_, reject) => {
    timerId = setTimeout(() => {
      const err = new Error(`${operationName} timed out after ${effectiveTimeout}ms.`);
      err.statusCode = 504;
      err.code = 'GATEWAY_TIMEOUT';
      err.isTransient = true;
      reject(err);
    }, effectiveTimeout);
  });

  try {
    return await Promise.race([Promise.resolve().then(fn), timeoutPromise]);
  } finally {
    if (timerId) clearTimeout(timerId);
  }
}

/**
 * Determines whether a Razorpay error represents a transient failure or rate limit (safe to back off).
 * Never treats 400, 401, 403, or 404 as transient.
 */
export function isTransientGatewayError(err) {
  if (!err) return false;
  if (err.isTransient || err.code === 'GATEWAY_TIMEOUT') return true;

  const statusCode = Number(err.statusCode || err.status || err.response?.status || 0);
  if (statusCode === 429 || statusCode >= 500) {
    return true;
  }

  const code = String(err.code || '').toUpperCase();
  if (['ECONNABORTED', 'ETIMEDOUT', 'ECONNRESET', 'ENOTFOUND', 'EAI_AGAIN'].includes(code)) {
    return true;
  }

  const msg = String(err.message || '');
  if (
    msg.includes("Cannot read properties of undefined (reading 'status')") ||
    msg.includes('timed out') ||
    msg.includes('network') ||
    msg.includes('Rate limit')
  ) {
    return true;
  }

  return false;
}

/**
 * Computes safe retry delay honoring HTTP Retry-After headers when rate-limited (429).
 */
export function computeBackoffDelayMs(err, attemptIndex = 0, baseDelayMs = 250) {
  const retryAfterRaw =
    err?.retryAfter ||
    err?.headers?.['retry-after'] ||
    err?.response?.headers?.['retry-after'];

  if (retryAfterRaw !== undefined) {
    const parsedSec = Number(retryAfterRaw);
    if (!Number.isNaN(parsedSec) && parsedSec > 0) {
      return Math.min(5000, Math.round(parsedSec * 1000));
    }
  }

  return Math.min(3000, baseDelayMs * Math.pow(2, attemptIndex));
}

/**
 * Executes an IDEMPOTENT Razorpay read operation (GET subscriptions/payments)
 * with timeout enforcement and bounded retries on 429 rate-limits, 5xx, and timeouts.
 */
export async function executeRazorpayRead(fn, options = {}) {
  const maxRetries = options.maxRetries ?? 2;
  const timeoutMs = options.timeoutMs ?? DEFAULT_GATEWAY_TIMEOUT_MS;
  const baseDelayMs = options.baseDelayMs ?? 200;
  const opName = options.operationName || 'Razorpay read';

  let lastError;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await executeWithGatewayTimeout(fn, timeoutMs, opName);
    } catch (rawErr) {
      const normalized = toRazorpayError(rawErr, `${opName} failed`);
      if (rawErr?.isTransient) normalized.isTransient = true;
      if (rawErr?.code === 'GATEWAY_TIMEOUT') normalized.code = 'GATEWAY_TIMEOUT';
      if (rawErr?.retryAfter !== undefined) normalized.retryAfter = rawErr.retryAfter;

      lastError = normalized;

      const transient = isTransientGatewayError(normalized);
      if (!transient || attempt >= maxRetries) {
        throw normalized;
      }

      const waitMs = computeBackoffDelayMs(rawErr, attempt, baseDelayMs);
      logger.warn(
        `[RazorpayResilience] Transient failure during ${opName} (attempt ${attempt + 1}/${
          maxRetries + 1
        }): ${formatRazorpayError(normalized)}. Retrying in ${waitMs}ms...`
      );
      await sleep(waitMs);
    }
  }

  throw lastError;
}

/**
 * Executes Razorpay subscription creation safely under timeouts/uncertain failures:
 * NEVER blindly calls subscriptions.create() a second time if an API timeout occurs;
 * instead inspects recent gateway subscriptions by notes.idempotencyKey before failing.
 */
export async function executeRazorpaySubscriptionCreateSafe(
  razorpayClient,
  createParams,
  idempotencyKey,
  options = {}
) {
  const timeoutMs = options.timeoutMs ?? DEFAULT_GATEWAY_TIMEOUT_MS;

  try {
    return await executeWithGatewayTimeout(
      () => razorpayClient.subscriptions.create(createParams),
      timeoutMs,
      'Razorpay subscriptions.create'
    );
  } catch (rawErr) {
    const normalized = toRazorpayError(rawErr, 'Razorpay subscriptions.create failed');
    if (rawErr?.isTransient) normalized.isTransient = true;
    if (rawErr?.code === 'GATEWAY_TIMEOUT') normalized.code = 'GATEWAY_TIMEOUT';

    // If uncertain timeout/5xx occurred and gateway supports listing, verify whether create succeeded
    if (
      isTransientGatewayError(normalized) &&
      idempotencyKey &&
      typeof razorpayClient?.subscriptions?.all === 'function'
    ) {
      try {
        const recent = await executeRazorpayRead(
          () => razorpayClient.subscriptions.all({ count: 10 }),
          { timeoutMs, maxRetries: 1, baseDelayMs: 150, operationName: 'Razorpay subscriptions.all check' }
        );
        const items = Array.isArray(recent?.items) ? recent.items : [];
        const matched = items.find((s) => s?.notes?.idempotencyKey === idempotencyKey);
        if (matched) {
          logger.info(
            `[RazorpayResilience] Recovered existing subscription ${matched.id} after uncertain create response.`
          );
          return matched;
        }
      } catch (checkErr) {
        logger.warn(
          `[RazorpayResilience] Post-timeout create verification check failed: ${formatRazorpayError(checkErr)}`
        );
      }
    }

    throw normalized;
  }
}

/**
 * Executes Razorpay subscription cancellation safely under timeouts/uncertain failures:
 * NEVER blindly retries cancel() after an uncertain timeout; instead fetches current gateway
 * subscription state to check whether cancellation already took effect.
 */
export async function executeRazorpaySubscriptionCancelSafe(
  razorpayClient,
  subscriptionId,
  cancelAtCycleEnd,
  options = {}
) {
  const timeoutMs = options.timeoutMs ?? DEFAULT_GATEWAY_TIMEOUT_MS;

  try {
    return await executeWithGatewayTimeout(
      () => razorpayClient.subscriptions.cancel(subscriptionId, cancelAtCycleEnd),
      timeoutMs,
      'Razorpay subscriptions.cancel'
    );
  } catch (rawErr) {
    const normalized = toRazorpayError(rawErr, 'Razorpay subscriptions.cancel failed');
    if (rawErr?.isTransient) normalized.isTransient = true;
    if (rawErr?.code === 'GATEWAY_TIMEOUT') normalized.code = 'GATEWAY_TIMEOUT';

    if (
      isTransientGatewayError(normalized) &&
      typeof razorpayClient?.subscriptions?.fetch === 'function'
    ) {
      try {
        const fetched = await executeRazorpayRead(
          () => razorpayClient.subscriptions.fetch(subscriptionId),
          { timeoutMs, maxRetries: 1, baseDelayMs: 150, operationName: 'Razorpay subscriptions.fetch after cancel timeout' }
        );
        const status = String(fetched?.status || '').toLowerCase();
        const isCancelledOnGateway =
          status === 'cancelled' ||
          (cancelAtCycleEnd && (fetched?.has_scheduled_changes === true || Boolean(fetched?.change_scheduled_at)));

        if (isCancelledOnGateway) {
          logger.info(
            `[RazorpayResilience] Confirmed cancellation already applied on gateway for ${subscriptionId} after uncertain response.`
          );
          return fetched;
        }
      } catch (fetchErr) {
        logger.warn(
          `[RazorpayResilience] Post-timeout cancel inspection failed for ${subscriptionId}: ${formatRazorpayError(fetchErr)}`
        );
      }
    }

    throw normalized;
  }
}
