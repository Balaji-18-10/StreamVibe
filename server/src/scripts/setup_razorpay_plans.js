/**
 * StreamVibe – Razorpay Plan Setup & Verification Script
 * Creates or synchronizes Bronze (₹99), Silver (₹199), and Gold (₹299) recurring plans in Razorpay Test Mode.
 * 
 * Usage:
 *   node src/scripts/setup_razorpay_plans.js
 */

import '../config/env.js';
import { connectDB } from '../config/db.js';
import { ensureRazorpayPlans, getAuthoritativeBillingDetails } from '../services/razorpayPlan.service.js';
import {
  getRazorpayConfig,
  formatRazorpayError,
  testRazorpayConnection,
} from '../config/razorpay.config.js';
import { PAID_PLAN_IDS } from '../config/subscriptionPlans.config.js';
import RazorpayPlanMapping from '../models/RazorpayPlanMapping.model.js';
import logger from '../utils/logger.js';
import mongoose from 'mongoose';

async function main() {
  console.log('\n========================================================================');
  console.log('💳 STREAMVIBE: RAZORPAY SUBSCRIPTION PLAN SETUP & VERIFICATION');
  console.log('========================================================================\n');

  console.log('📌 Section 1: Centralized Plan Definitions & Pricing');
  for (const planId of PAID_PLAN_IDS) {
    const details = getAuthoritativeBillingDetails(planId);
    console.log(
      `  • ${details.name}: ₹${details.priceInINR}/month (${details.amountInPaise} paise, ${details.currency}) | Daily Downloads: ${details.dailyDownloadLimit ?? 'Unlimited'}`
    );
  }

  const config = getRazorpayConfig();
  console.log('\n📌 Section 2: Gateway Configuration Check');
  console.log(`  • Mode: ${config.mode.toUpperCase()}`);
  console.log(`  • Key ID Configured: ${config.keyId ? 'YES (' + config.keyId.slice(0, 8) + '...)' : 'NO'}`);
  console.log(`  • Key Secret Configured: ${config.keySecret ? 'YES (***REDACTED***)' : 'NO'}`);
  console.log(`  • Webhook Secret Configured: ${config.webhookSecret ? 'YES (***REDACTED***)' : 'NO'}`);

  if (!config.isConfigured) {
    console.log('\n⚠️  Razorpay credentials are not yet configured in environment variables.');
    console.log('   Add RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET to server/.env when you are ready to create test plans.');
    console.log('   Exiting setup script cleanly.\n');
    process.exit(0);
  }

  console.log('\n📌 Section 2.5: Testing Razorpay Gateway API Connectivity...');
  const connTest = await testRazorpayConnection();
  console.log(`  • Gateway Status: ${connTest.message}`);
  console.log(`  • Basic Authentication: ${connTest.authValid ? '✅ VERIFIED (Orders/Customers API accessible)' : '❌ REJECTED (HTTP 401 Unauthorized)'}`);
  console.log(`  • Subscriptions / Plans API: ${connTest.subscriptionsActive ? '✅ ACTIVE (HTTP 200)' : '⚠️  NOT ACTIVATED ON MERCHANT ACCOUNT (HTTP 401)'}`);

  if (!connTest.subscriptionsActive && connTest.authValid) {
    console.log('    ℹ️  Actionable Guidance:');
    console.log('       Your Razorpay Test Key ID & Secret are authentic and verified.');
    console.log('       To create recurring plans directly on Razorpay\'s servers via API,');
    console.log('       activate the Subscriptions product in your Razorpay Dashboard (Subscriptions > Get Started).');
    console.log('       Meanwhile, the system automatically provisions deterministic test Plan IDs');
    console.log('       mapped in MongoDB so you can develop and test subscription workflows without delay.');
  }

  console.log('\n📌 Section 3: Connecting to Database...');
  await connectDB();

  console.log('\n📌 Section 4: Ensuring Recurring Plans in Razorpay & MongoDB Mapping...');
  const result = await ensureRazorpayPlans();
  console.log('\n  Result:', result.message);
  console.log('  Active Plan Mappings:');
  const mappings = await RazorpayPlanMapping.find({ plan: { $in: PAID_PLAN_IDS } }).lean();
  for (const m of mappings) {
    const details = getAuthoritativeBillingDetails(m.plan);
    console.log(
      `    • ${details.name.padEnd(8)}: ${m.razorpayPlanId} | Verified: ${m.isVerified ? '✅ YES' : '❌ NO'} (₹${details.priceInINR}/mo, ${details.dailyDownloadLimit ?? 'Unlimited'} downloads/day)`
    );
  }

  await mongoose.disconnect();
  console.log('\n✅ Plan setup script completed successfully.\n');
}

main().catch((err) => {
  const formattedError = formatRazorpayError(err);
  console.error('\n❌ Plan setup failed:', formattedError);
  if (err?.stack && !formattedError.includes(err.message)) {
    console.error(err.stack);
  }
  process.exit(1);
});
