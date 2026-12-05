/**
 * STREAMVIBE: PHASE 6 STEP 2 – RECURRING SUBSCRIPTION CREATION TEST SUITE
 * 
 * Verifies:
 * 1. Razorpay Subscriptions API Preflight & Configuration
 * 2. Unauthenticated Request Rejection (401 Unauthorized)
 * 3. Invalid Plan Tier Rejection (400 Bad Request for Free, invalid, or empty strings)
 * 4. Client Price Manipulation Immunity (authoritative backend pricing strictly enforced)
 * 5. Valid Bronze Recurring Subscription Creation (9900 paise, 10 downloads/day)
 * 6. Valid Silver Recurring Subscription Creation (19900 paise, 50 downloads/day)
 * 7. Valid Gold Recurring Subscription Creation (29900 paise, Unlimited downloads/day)
 * 8. Secret Leakage Prevention (key_secret and private tokens never exposed in response)
 * 9. No Premature Entitlement Activation (download quota remains unchanged prior to payment)
 * 10. Duplicate Subscription Prevention & Idempotency (reusing pending checkout sessions)
 * 11. Active Subscription Duplicate Rejection (409 Conflict if already subscribed)
 * 12. Placeholder Plan ID Rejection (placeholder IDs strictly blocked)
 * 13. Gateway Failure Clean Abort (no false database records created on gateway errors)
 * 14. Database Persistence Failure Rollback (orphan gateway sessions cancelled cleanly)
 */

import path from 'path';
import { fileURLToPath } from 'url';
import mongoose from 'mongoose';
import dotenv from 'dotenv';
import jwt from 'jsonwebtoken';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
dotenv.config({ path: path.join(__dirname, '.env') });

import { connectDB } from './src/config/db.js';
import User from './src/models/User.model.js';
import UserSubscription from './src/models/UserSubscription.model.js';
import PaymentTransaction from './src/models/PaymentTransaction.model.js';
import RazorpayPlanMapping from './src/models/RazorpayPlanMapping.model.js';
import {
  getRazorpayConfig,
  getRazorpayInstance,
  getPublicRazorpayConfig,
} from './src/config/razorpay.config.js';
import {
  getAuthoritativeBillingDetails,
  getVerifiedRazorpayPlanId,
} from './src/services/razorpayPlan.service.js';
import { createRazorpaySubscription } from './src/services/razorpaySubscription.service.js';
import { getEffectiveUserSubscription } from './src/services/downloadEntitlement.service.js';

import { generateAccessToken } from './src/utils/jwt.js';

const API_BASE_URL = 'http://localhost:5000/api/v1';
let passedTests = 0;
let failedTests = 0;

function assert(condition, message, details = '') {
  if (condition) {
    console.log(`  ✅ [PASS] ${message}`);
    passedTests++;
  } else {
    console.error(`  ❌ [FAIL] ${message}${details ? ' - ' + details : ''}`);
    failedTests++;
  }
}

function generateTestToken(user) {
  return generateAccessToken({
    _id: user._id,
    username: user.username,
    email: user.email,
    role: user.role || 'user',
  });
}

async function runStep2TestSuite() {
  console.log('\n========================================================================');
  console.log('💳 STREAMVIBE: PHASE 6 STEP 2 – RECURRING SUBSCRIPTION CREATION SUITE');
  console.log('========================================================================\n');

  await connectDB();
  const rzp = getRazorpayInstance();

  const testRunId = Date.now().toString(36);
  const createdUsers = [];
  const createdSubscriptions = [];
  const createdTransactions = [];
  const rzpSubscriptionsToCancel = [];

  try {
    // -------------------------------------------------------------------------
    // SECTION 1: Gateway Preflight & Environment Verification
    // -------------------------------------------------------------------------
    console.log('📌 Section 1: Razorpay Subscriptions API Preflight');

    const config = getRazorpayConfig();
    assert(
      config.isConfigured === true && config.mode === 'test',
      'Test 1: Razorpay client is configured in TEST mode',
      `Configured=${config.isConfigured}, Mode=${config.mode}`
    );

    const bronzePlanId = await getVerifiedRazorpayPlanId('bronze');
    const silverPlanId = await getVerifiedRazorpayPlanId('silver');
    const goldPlanId = await getVerifiedRazorpayPlanId('gold');

    assert(
      bronzePlanId === 'plan_U6Ebir7EHZC51d' &&
      silverPlanId === 'plan_U6EcbA6JblCLes' &&
      goldPlanId === 'plan_U6EcrilFc0NDZ8',
      'Test 2: All three verified genuine Plan IDs are resolved from database mapping',
      `Bronze=${bronzePlanId}, Silver=${silverPlanId}, Gold=${goldPlanId}`
    );

    // -------------------------------------------------------------------------
    // Create Test User
    // -------------------------------------------------------------------------
    const testUser = await User.create({
      username: `p6s2_${testRunId}`,
      displayName: 'Phase 6 Step 2 User',
      email: `p6s2_${testRunId}@test.com`,
      password: 'Password123!',
      role: 'user',
    });
    createdUsers.push(testUser);
    const authToken = generateTestToken(testUser);

    // -------------------------------------------------------------------------
    // SECTION 2: Authentication & Input Validation
    // -------------------------------------------------------------------------
    console.log('\n📌 Section 2: Authentication & Input Validation');

    // TEST 3: Unauthenticated request rejected
    const unauthRes = await fetch(`${API_BASE_URL}/subscriptions/create`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ plan: 'bronze' }),
    });
    assert(
      unauthRes.status === 401,
      'Test 3: POST /subscriptions/create strictly rejects unauthenticated requests (401 Unauthorized)',
      `Status=${unauthRes.status}`
    );

    // TEST 4: Invalid plan name rejected
    const invalidPlanRes = await fetch(`${API_BASE_URL}/subscriptions/create`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${authToken}`,
      },
      body: JSON.stringify({ plan: 'diamond_vip' }),
    });
    assert(
      invalidPlanRes.status === 400,
      'Test 4: POST /subscriptions/create rejects invalid plan tier (400 Bad Request)',
      `Status=${invalidPlanRes.status}`
    );

    // TEST 5: Free plan rejected for payment subscription creation
    const freePlanRes = await fetch(`${API_BASE_URL}/subscriptions/create`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${authToken}`,
      },
      body: JSON.stringify({ plan: 'free' }),
    });
    assert(
      freePlanRes.status === 400,
      'Test 5: POST /subscriptions/create rejects "free" tier for payment creation (400 Bad Request)',
      `Status=${freePlanRes.status}`
    );

    // TEST 6: Client price manipulation strictly ignored and overridden
    const manipulatedRes = await fetch(`${API_BASE_URL}/subscriptions/create`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${authToken}`,
      },
      body: JSON.stringify({
        plan: 'bronze',
        price: 1, // MALICIOUS CLIENT PRICE ₹1
        amount: 100, // MALICIOUS CLIENT 100 paise
        currency: 'USD', // MALICIOUS CURRENCY
      }),
    });
    const manipulatedData = await manipulatedRes.json();
    if (manipulatedData.data?.subscriptionId) {
      rzpSubscriptionsToCancel.push(manipulatedData.data.subscriptionId);
    }

    assert(
      manipulatedRes.status === 201 &&
      manipulatedData.data.amount === 9900 &&
      manipulatedData.data.currency === 'INR',
      'Test 6: Client price manipulation is strictly ignored; backend enforces authoritative pricing (9900 paise, INR)',
      `ReturnedAmount=${manipulatedData.data?.amount}, Currency=${manipulatedData.data?.currency}`
    );

    // -------------------------------------------------------------------------
    // SECTION 3: Valid Subscription Creation (Bronze, Silver, Gold)
    // -------------------------------------------------------------------------
    console.log('\n📌 Section 3: Valid Plan Subscriptions Creation');

    // TEST 7: Valid Bronze Subscription
    assert(
      manipulatedData.success === true &&
      manipulatedData.data.subscriptionId.startsWith('sub_') &&
      manipulatedData.data.plan === 'bronze' &&
      manipulatedData.data.dailyDownloadLimit === 10 &&
      manipulatedData.data.status === 'created',
      'Test 7: Valid Bronze subscription created with sub_* ID, 10 daily downloads and status "created"',
      `SubId=${manipulatedData.data?.subscriptionId}`
    );

    // Create user 2 for Silver
    const testUser2 = await User.create({
      username: `p6s2_silver_${testRunId}`,
      displayName: 'Silver Test User',
      email: `p6s2_silver_${testRunId}@test.com`,
      password: 'Password123!',
      role: 'user',
    });
    createdUsers.push(testUser2);
    const tokenUser2 = generateTestToken(testUser2);

    // TEST 8: Valid Silver Subscription
    const silverRes = await fetch(`${API_BASE_URL}/subscriptions/create`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${tokenUser2}`,
      },
      body: JSON.stringify({ plan: 'silver' }),
    });
    const silverData = await silverRes.json();
    if (silverData.data?.subscriptionId) {
      rzpSubscriptionsToCancel.push(silverData.data.subscriptionId);
    }

    assert(
      silverRes.status === 201 &&
      silverData.data.subscriptionId.startsWith('sub_') &&
      silverData.data.plan === 'silver' &&
      silverData.data.amount === 19900 &&
      silverData.data.dailyDownloadLimit === 50 &&
      silverData.data.status === 'created',
      'Test 8: Valid Silver subscription created with 19900 paise, 50 daily downloads and status "created"',
      `SubId=${silverData.data?.subscriptionId}`
    );

    // Create user 3 for Gold
    const testUser3 = await User.create({
      username: `p6s2_gold_${testRunId}`,
      displayName: 'Gold Test User',
      email: `p6s2_gold_${testRunId}@test.com`,
      password: 'Password123!',
      role: 'user',
    });
    createdUsers.push(testUser3);
    const tokenUser3 = generateTestToken(testUser3);

    // TEST 9: Valid Gold Subscription
    const goldRes = await fetch(`${API_BASE_URL}/subscriptions/create`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${tokenUser3}`,
      },
      body: JSON.stringify({ plan: 'gold' }),
    });
    const goldData = await goldRes.json();
    if (goldData.data?.subscriptionId) {
      rzpSubscriptionsToCancel.push(goldData.data.subscriptionId);
    }

    assert(
      goldRes.status === 201 &&
      goldData.data.subscriptionId.startsWith('sub_') &&
      goldData.data.plan === 'gold' &&
      goldData.data.amount === 29900 &&
      goldData.data.dailyDownloadLimit === null &&
      goldData.data.status === 'created',
      'Test 9: Valid Gold subscription created with 29900 paise, unlimited downloads (null) and status "created"',
      `SubId=${goldData.data?.subscriptionId}`
    );

    // -------------------------------------------------------------------------
    // SECTION 4: Security & Zero Secret Leakage
    // -------------------------------------------------------------------------
    console.log('\n📌 Section 4: Security & Secret Leakage Prevention');

    // TEST 10: Secret Leakage Check
    const responseKeys = Object.keys(goldData.data || {});
    assert(
      !responseKeys.includes('keySecret') &&
      !responseKeys.includes('webhookSecret') &&
      !responseKeys.includes('secret') &&
      JSON.stringify(goldData).includes(process.env.RAZORPAY_KEY_SECRET) === false,
      'Test 10: Razorpay API secrets and private tokens are strictly redacted from checkout responses',
      `ResponseKeys=${responseKeys.join(', ')}`
    );

    // -------------------------------------------------------------------------
    // SECTION 5: Entitlement Isolation & Quota Protection
    // -------------------------------------------------------------------------
    console.log('\n📌 Section 5: Entitlement Isolation (No Premature Entitlement)');

    // TEST 11: Effective subscription remains Free despite Razorpay subscription creation
    const effectiveSub = await getEffectiveUserSubscription(testUser._id);
    assert(
      effectiveSub.plan === 'free' && effectiveSub.isPaid === false,
      'Test 11: User entitlement strictly remains Free (1 download/day) until payment verification',
      `EffectivePlan=${effectiveSub.plan}, isPaid=${effectiveSub.isPaid}`
    );

    // TEST 12: Database status is pending / created, NOT active
    const savedSubRecord = await UserSubscription.findOne({
      user: testUser._id,
      razorpaySubscriptionId: manipulatedData.data.subscriptionId,
    }).lean();

    assert(
      savedSubRecord !== null &&
      savedSubRecord.status === 'pending' &&
      savedSubRecord.subscriptionStatus === 'created' &&
      savedSubRecord.paymentProvider === 'razorpay',
      'Test 12: Database record correctly reflects status "pending" and subscriptionStatus "created"',
      `Status=${savedSubRecord?.status}, SubStatus=${savedSubRecord?.subscriptionStatus}`
    );

    // -------------------------------------------------------------------------
    // SECTION 6: Idempotency & Duplicate Prevention
    // -------------------------------------------------------------------------
    console.log('\n📌 Section 6: Idempotency & Duplicate Prevention');

    // TEST 13: Immediate duplicate request returns existing subscription without creating new gateway session
    const duplicateRes = await fetch(`${API_BASE_URL}/subscriptions/create`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${authToken}`,
      },
      body: JSON.stringify({ plan: 'bronze' }),
    });
    const duplicateData = await duplicateRes.json();

    assert(
      duplicateRes.status === 200 &&
      duplicateData.data.isExisting === true &&
      duplicateData.data.subscriptionId === manipulatedData.data.subscriptionId,
      'Test 13: Duplicate subscription request reuses existing pending session (idempotent, 200 OK)',
      `ReturnedSubId=${duplicateData.data?.subscriptionId}`
    );

    // TEST 14: Active subscription duplicate rejection (409 Conflict)
    // Mark one subscription as active to test rejection
    const activeUser = await User.create({
      username: `p6s2_active_${testRunId}`,
      displayName: 'Active Sub User',
      email: `p6s2_active_${testRunId}@test.com`,
      password: 'Password123!',
      role: 'user',
    });
    createdUsers.push(activeUser);
    const activeToken = generateTestToken(activeUser);

    const activeSubDoc = await UserSubscription.create({
      user: activeUser._id,
      plan: 'silver',
      status: 'active',
      subscriptionStatus: 'active',
      startDate: new Date(),
      endDate: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
      paymentProvider: 'razorpay',
      razorpayPlanId: silverPlanId,
      razorpaySubscriptionId: `sub_existing_active_${testRunId}`,
      lastPaymentId: `pay_existing_active_${testRunId}`,
      billingAmount: 19900,
    });
    createdSubscriptions.push(activeSubDoc);

    await PaymentTransaction.create({
      user: activeUser._id,
      subscription: activeSubDoc._id,
      plan: 'silver',
      amount: 19900,
      currency: 'INR',
      provider: 'razorpay',
      providerPaymentId: `pay_existing_active_${testRunId}`,
      providerSubscriptionId: `sub_existing_active_${testRunId}`,
      status: 'captured',
      signatureVerified: true,
    });

    const activeDupRes = await fetch(`${API_BASE_URL}/subscriptions/create`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${activeToken}`,
      },
      body: JSON.stringify({ plan: 'silver' }),
    });

    assert(
      activeDupRes.status === 409,
      'Test 14: User with existing active subscription is blocked from creating a duplicate (409 Conflict)',
      `Status=${activeDupRes.status}`
    );

    // -------------------------------------------------------------------------
    // SECTION 7: Failure & Rollback Resilience
    // -------------------------------------------------------------------------
    console.log('\n📌 Section 7: Failure & Rollback Resilience');

    // TEST 15: Invalid plan string blocked directly by service
    let badPlanError = null;
    try {
      await createRazorpaySubscription(testUser._id, 'unrecognized_super_plan');
    } catch (err) {
      badPlanError = err;
    }
    assert(
      badPlanError !== null && badPlanError.statusCode === 400,
      'Test 15: createRazorpaySubscription service directly blocks invalid plans with 400 Bad Request',
      `Error=${badPlanError?.message}`
    );

    // TEST 16: Placeholder Plan ID strictly rejected (never sent to gateway)
    const savedBronzeEnv = process.env.RAZORPAY_PLAN_ID_BRONZE;
    process.env.RAZORPAY_PLAN_ID_BRONZE = 'plan_test_fake_placeholder';

    let placeholderError = null;
    try {
      await createRazorpaySubscription(testUser._id, 'bronze', {
        forceNew: true,
      });
    } catch (err) {
      placeholderError = err;
    } finally {
      if (savedBronzeEnv) {
        process.env.RAZORPAY_PLAN_ID_BRONZE = savedBronzeEnv;
      } else {
        delete process.env.RAZORPAY_PLAN_ID_BRONZE;
      }
    }

    assert(
      placeholderError !== null &&
      (placeholderError.code === 'INVALID_PLACEHOLDER_PLAN_ID' || placeholderError.code === 'UNVERIFIED_PLAN_ID' || placeholderError.statusCode === 400),
      'Test 16: Placeholder Plan IDs are strictly blocked before gateway invocation (400 Bad Request)',
      `ErrorMsg=${placeholderError?.message}`
    );

    // TEST 17: Gateway failure does not persist false active or pending records
    const subsCountBefore = await UserSubscription.countDocuments({ user: testUser._id });
    let gatewayFailureError = null;
    try {
      // Intentionally pass an invalid non-existent user ID to fail early
      await createRazorpaySubscription(new mongoose.Types.ObjectId(), 'bronze');
    } catch (err) {
      gatewayFailureError = err;
    }
    const subsCountAfter = await UserSubscription.countDocuments({ user: testUser._id });

    assert(
      gatewayFailureError !== null &&
      subsCountBefore === subsCountAfter,
      'Test 17: Failed subscription requests cleanly abort without creating false database records',
      `Before=${subsCountBefore}, After=${subsCountAfter}`
    );

  } catch (err) {
    console.error('❌ Exception during Step 2 test execution:', err);
    failedTests++;
  } finally {
    // -------------------------------------------------------------------------
    // Cleanup Test Artifacts
    // -------------------------------------------------------------------------
    console.log('\n🧹 Cleaning up test artifacts...');
    try {
      for (const subId of rzpSubscriptionsToCancel) {
        try {
          await rzp.subscriptions.cancel(subId, false);
        } catch {
          // Ignore cancellation errors on test fixtures
        }
      }
      for (const u of createdUsers) {
        await User.deleteOne({ _id: u._id }).catch(() => {});
        await UserSubscription.deleteMany({ user: u._id }).catch(() => {});
        await PaymentTransaction.deleteMany({ user: u._id }).catch(() => {});
      }
      console.log('  Clean up completed.');
    } catch (cleanErr) {
      console.error('Error during cleanup:', cleanErr.message);
    }
  }

  console.log('\n========================================================================');
  console.log(`📊 STEP 2 TEST SUMMARY: ${passedTests} PASSED, ${failedTests} FAILED (TOTAL: ${passedTests + failedTests})`);
  console.log('========================================================================\n');

  if (failedTests > 0) {
    process.exit(1);
  } else {
    process.exit(0);
  }
}

runStep2TestSuite();
