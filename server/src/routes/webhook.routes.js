/**
 * Webhook Routes
 * Dedicated raw-body routes for external payment gateway webhook verification.
 */

import express, { Router } from 'express';
import { handleRazorpayWebhook } from '../controllers/webhook.controller.js';

const router = Router();

// Capture exact raw Buffer bytes ONLY for Razorpay webhook signature verification
router.post(
  '/razorpay',
  express.raw({ type: '*/*', limit: '2mb' }),
  handleRazorpayWebhook
);

export default router;
