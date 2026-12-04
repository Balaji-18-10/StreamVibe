/**
 * Razorpay Webhook Controller
 * Receives raw-body webhook events from Razorpay, verifies X-Razorpay-Signature,
 * and delegates to idempotent webhook processor.
 */

import { processRazorpayWebhook } from '../services/razorpayWebhook.service.js';
import logger from '../utils/logger.js';

/**
 * POST /api/v1/webhooks/razorpay
 * Mounted BEFORE global express.json() middleware with route-level express.raw()
 * so signature verification runs strictly over exact raw bytes.
 */
export async function handleRazorpayWebhook(req, res) {
  try {
    const result = await processRazorpayWebhook(req.body, req.headers);

    return res.status(200).json({
      success: true,
      data: result,
    });
  } catch (err) {
    const statusCode = err.statusCode || 500;
    logger.warn(`[WebhookController] Razorpay webhook rejected (${statusCode}): ${err.message}`);

    return res.status(statusCode).json({
      success: false,
      message: err.message || 'Webhook processing failed.',
      code: err.code || 'WEBHOOK_PROCESSING_FAILED',
    });
  }
}
