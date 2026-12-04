/**
 * StreamVibe – Sync Genuine Razorpay Plan IDs Script
 * Updates MongoDB RazorpayPlanMapping with genuine Test Mode plans from Razorpay Dashboard.
 */

import '../config/env.js';
import { connectDB } from '../config/db.js';
import { syncRazorpayPlanIds, getAuthoritativeBillingDetails } from '../services/razorpayPlan.service.js';
import RazorpayPlanMapping from '../models/RazorpayPlanMapping.model.js';
import { PAID_PLAN_IDS } from '../config/subscriptionPlans.config.js';
import mongoose from 'mongoose';

const GENUINE_RAZORPAY_PLANS = {
  bronze: 'plan_U6Ebir7EHZC51d',
  silver: 'plan_U6EcbA6JblCLes',
  gold: 'plan_U6EcrilFc0NDZ8',
};

async function main() {
  console.log('\n========================================================================');
  console.log('💳 STREAMVIBE: SYNC GENUINE RAZORPAY TEST MODE PLAN IDS');
  console.log('========================================================================\n');

  console.log('📌 Connecting to Database...');
  await connectDB();

  console.log('\n📌 Synchronizing Genuine Razorpay Plan IDs...');
  const result = await syncRazorpayPlanIds(GENUINE_RAZORPAY_PLANS, {
    source: 'razorpay_dashboard_test',
  });
  console.log('  Result:', result.message);

  console.log('\n📌 Verified Active Plan Mappings in Database:');
  const mappings = await RazorpayPlanMapping.find({ plan: { $in: PAID_PLAN_IDS } }).lean();
  for (const m of mappings) {
    const details = getAuthoritativeBillingDetails(m.plan);
    console.log(
      `  • ${details.name.padEnd(8)}: ${m.razorpayPlanId} | Verified: ${m.isVerified ? '✅ YES' : '❌ NO'} | Mode: ${m.mode.toUpperCase()} (₹${details.priceInINR}/mo, ${details.dailyDownloadLimit ?? 'Unlimited'} downloads/day)`
    );
  }

  await mongoose.disconnect();
  console.log('\n✅ Plan synchronization completed successfully.\n');
}

main().catch((err) => {
  console.error('\n❌ Plan sync failed:', err);
  process.exit(1);
});
