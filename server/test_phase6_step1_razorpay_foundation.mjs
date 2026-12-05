/**
 * STREAMVIBE: PHASE 6 STEP 1 – RAZORPAY SUBSCRIPTION FOUNDATION TEST SUITE
 * 
 * Verifies:
 * 1. Subscription Plan Configuration & Exact Pricing in INR and Paise
 * 2. Monthly Recurring Billing Configuration & Gold Unlimited Quota Representation (null / isUnlimited: true)
 * 3. Razorpay Missing-Credential Handling & Zero Secret Exposure
 * 4. PaymentTransaction Model Validation, Schema Security & Idempotency / Duplicate ID Protection
 * 5. Backward Compatibility with Existing UserSubscription Records
 * 6. Razorpay Plan Mapping & Authoritative Backend Pricing Enforcement
 */

import path from 'path';
import { fileURLToPath } from 'url';
import mongoose from 'mongoose';
import dotenv from 'dotenv';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
dotenv.config({ path: path.join(__dirname, '.env') });

import { connectDB } from './src/config/db.js';
import User from './src/models/User.model.js';
import UserSubscription from './src/models/UserSubscription.model.js';
import PaymentTransaction from './src/models/PaymentTransaction.model.js';
import RazorpayPlanMapping from './src/models/RazorpayPlanMapping.model.js';
import {
  SUBSCRIPTION_PLANS,
  VALID_PLAN_IDS,
  PAID_PLAN_IDS,
  SUBSCRIPTION_CURRENCY,
  BILLING_PERIOD_MONTHLY,
  BILLING_INTERVAL_MONTHLY,
  getSubscriptionPlan,
  normalizePlan,
  isPaidPlan,
  getPlanAmountInPaise,
} from './src/config/subscriptionPlans.config.js';
import {
  getRazorpayConfig,
  getRazorpayInstance,
  getPublicRazorpayConfig,
  validateRazorpayConfig,
} from './src/config/razorpay.config.js';
import {
  getAuthoritativeBillingDetails,
  getRazorpayPlanId,
  isPlaceholderPlanId,
  validateSubscriptionPlanId,
  getVerifiedRazorpayPlanId,
} from './src/services/razorpayPlan.service.js';
import { getEffectiveUserSubscription } from './src/services/downloadEntitlement.service.js';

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

async function runStep1TestSuite() {
  console.log('\n========================================================================');
  console.log('💳 STREAMVIBE: PHASE 6 STEP 1 – RAZORPAY SUBSCRIPTION FOUNDATION SUITE');
  console.log('========================================================================\n');

  await connectDB();
  await UserSubscription.collection.dropIndex('razorpaySubscriptionId_1').catch(() => {});
  await UserSubscription.init();
  await PaymentTransaction.init();
  await RazorpayPlanMapping.init();

  const testRunId = Date.now().toString(36);
  const createdUsers = [];
  const createdSubscriptions = [];
  const createdTransactions = [];
  const createdMappings = [];
  let existingBronzeMapping = null;

  try {
    // -------------------------------------------------------------------------
    // SECTION 1: Subscription Plan Configuration & Exact Pricing in INR and Paise
    // -------------------------------------------------------------------------
    console.log('📌 Section 1: Subscription Plan Configuration & Exact Pricing');

    // TEST 1: Free tier pricing and downloads
    const freePlan = getSubscriptionPlan('free');
    assert(
      freePlan.id === 'free' &&
      freePlan.price === 0 &&
      freePlan.amountInPaise === 0 &&
      freePlan.dailyLimit === 1 &&
      freePlan.isUnlimited === false,
      'Test 1: Free tier is exactly ₹0 (0 paise) with 1 download per day',
      `Price=${freePlan.price}, Paise=${freePlan.amountInPaise}, Limit=${freePlan.dailyLimit}`
    );

    // TEST 2: Bronze tier pricing and downloads
    const bronzePlan = getSubscriptionPlan('bronze');
    assert(
      bronzePlan.id === 'bronze' &&
      bronzePlan.price === 99 &&
      bronzePlan.amountInPaise === 9900 &&
      bronzePlan.dailyLimit === 10 &&
      bronzePlan.isUnlimited === false,
      'Test 2: Bronze tier is exactly ₹99 (9900 paise) with 10 downloads per day',
      `Price=${bronzePlan.price}, Paise=${bronzePlan.amountInPaise}, Limit=${bronzePlan.dailyLimit}`
    );

    // TEST 3: Silver tier pricing and downloads
    const silverPlan = getSubscriptionPlan('silver');
    assert(
      silverPlan.id === 'silver' &&
      silverPlan.price === 199 &&
      silverPlan.amountInPaise === 19900 &&
      silverPlan.dailyLimit === 50 &&
      silverPlan.isUnlimited === false,
      'Test 3: Silver tier is exactly ₹199 (19900 paise) with 50 downloads per day',
      `Price=${silverPlan.price}, Paise=${silverPlan.amountInPaise}, Limit=${silverPlan.dailyLimit}`
    );

    // TEST 4: Gold tier pricing and UNLIMITED downloads representation
    const goldPlan = getSubscriptionPlan('gold');
    assert(
      goldPlan.id === 'gold' &&
      goldPlan.price === 299 &&
      goldPlan.amountInPaise === 29900 &&
      goldPlan.dailyLimit === null &&
      goldPlan.isUnlimited === true &&
      goldPlan.dailyLimit !== Infinity,
      'Test 4: Gold tier is exactly ₹299 (29900 paise) with unlimited downloads represented as dailyLimit: null (never Infinity)',
      `Price=${goldPlan.price}, Paise=${goldPlan.amountInPaise}, Limit=${goldPlan.dailyLimit}, isUnlimited=${goldPlan.isUnlimited}`
    );

    // TEST 5: Currency and billing period
    assert(
      SUBSCRIPTION_CURRENCY === 'INR' &&
      BILLING_PERIOD_MONTHLY === 'monthly' &&
      BILLING_INTERVAL_MONTHLY === 1 &&
      bronzePlan.currency === 'INR' &&
      bronzePlan.billingPeriod === 'monthly' &&
      bronzePlan.billingInterval === 1,
      'Test 5: Recurring billing configuration is strictly Monthly (interval: 1) in Currency: INR',
      `Currency=${SUBSCRIPTION_CURRENCY}, Period=${BILLING_PERIOD_MONTHLY}, Interval=${BILLING_INTERVAL_MONTHLY}`
    );

    // -------------------------------------------------------------------------
    // SECTION 2: Razorpay Gateway Configuration & Security Isolation
    // -------------------------------------------------------------------------
    console.log('\n📌 Section 2: Razorpay Configuration & Secret Leakage Prevention');

    // TEST 6: Public configuration never exposes secret keys
    const publicConfig = getPublicRazorpayConfig();
    assert(
      publicConfig.currency === 'INR' &&
      publicConfig.keySecret === undefined &&
      publicConfig.webhookSecret === undefined &&
      !('keySecret' in publicConfig) &&
      !('webhookSecret' in publicConfig),
      'Test 6: Public Razorpay configuration strictly redacts key_secret and webhook_secret',
      `Keys=${Object.keys(publicConfig).join(', ')}`
    );

    // TEST 7: Missing credentials fail safely without leaking sensitive details
    // Temporarily unset env vars to test fail-safe error
    const savedKeyId = process.env.RAZORPAY_KEY_ID;
    const savedKeySecret = process.env.RAZORPAY_KEY_SECRET;
    delete process.env.RAZORPAY_KEY_ID;
    delete process.env.RAZORPAY_KEY_SECRET;

    let missingCredsError = null;
    try {
      getRazorpayInstance(true);
    } catch (err) {
      missingCredsError = err;
    }

    assert(
      missingCredsError !== null &&
      missingCredsError.statusCode === 503 &&
      missingCredsError.code === 'RAZORPAY_NOT_CONFIGURED' &&
      missingCredsError.message.includes('Missing required environment variables') &&
      !missingCredsError.message.includes('undefined') &&
      !missingCredsError.message.includes('null'),
      'Test 7: Missing Razorpay credentials fail safely with 503 status and clear error without leaking secrets',
      `Code=${missingCredsError?.code}, Msg=${missingCredsError?.message}`
    );

    // Restore env vars
    if (savedKeyId) process.env.RAZORPAY_KEY_ID = savedKeyId;
    if (savedKeySecret) process.env.RAZORPAY_KEY_SECRET = savedKeySecret;

    // -------------------------------------------------------------------------
    // SECTION 3: PaymentTransaction Model Validation & Security
    // -------------------------------------------------------------------------
    console.log('\n📌 Section 3: PaymentTransaction Model Validation & Uniqueness Constraints');

    // Create a test user
    const userTest = await User.create({
      username: `p6_tx_${testRunId}`,
      displayName: 'Phase 6 Transaction User',
      email: `p6_tx_${testRunId}@test.com`,
      password: 'Password123!',
      role: 'user',
    });
    createdUsers.push(userTest);

    // TEST 8: Valid PaymentTransaction document creation
    const tx1 = await PaymentTransaction.create({
      user: userTest._id,
      plan: 'bronze',
      amount: 9900,
      currency: 'INR',
      provider: 'razorpay',
      providerPaymentId: `pay_test_${testRunId}_1`,
      providerSubscriptionId: `sub_test_${testRunId}_1`,
      idempotencyKey: `idem_test_${testRunId}_1`,
      status: 'captured',
      paymentMethod: 'upi', // Allowed category, no private details
    });
    createdTransactions.push(tx1);

    assert(
      tx1._id &&
      tx1.amount === 9900 &&
      tx1.currency === 'INR' &&
      tx1.status === 'captured' &&
      tx1.paymentMethod === 'upi',
      'Test 8: PaymentTransaction document created successfully with required fields and status captured',
      `ID=${tx1._id}, Amount=${tx1.amount}, Method=${tx1.paymentMethod}`
    );

    // TEST 9: Duplicate providerPaymentId rejected by unique sparse index
    let dupPaymentIdError = null;
    try {
      await PaymentTransaction.create({
        user: userTest._id,
        plan: 'silver',
        amount: 19900,
        currency: 'INR',
        provider: 'razorpay',
        providerPaymentId: `pay_test_${testRunId}_1`, // DUPLICATE!
        idempotencyKey: `idem_test_${testRunId}_unique`,
      });
    } catch (err) {
      dupPaymentIdError = err;
    }

    assert(
      dupPaymentIdError !== null &&
      (dupPaymentIdError.code === 11000 || dupPaymentIdError.message?.includes('duplicate key')),
      'Test 9: Duplicate providerPaymentId is strictly rejected by MongoDB unique index (code 11000)',
      `ErrCode=${dupPaymentIdError?.code}`
    );

    // TEST 10: Duplicate idempotencyKey rejected by unique sparse index
    let dupIdemError = null;
    try {
      await PaymentTransaction.create({
        user: userTest._id,
        plan: 'gold',
        amount: 29900,
        currency: 'INR',
        provider: 'razorpay',
        providerPaymentId: `pay_test_${testRunId}_2`,
        idempotencyKey: `idem_test_${testRunId}_1`, // DUPLICATE IDEMPOTENCY KEY!
      });
    } catch (err) {
      dupIdemError = err;
    }

    assert(
      dupIdemError !== null &&
      (dupIdemError.code === 11000 || dupIdemError.message?.includes('duplicate key')),
      'Test 10: Duplicate idempotencyKey is strictly rejected by MongoDB unique index (code 11000)',
      `ErrCode=${dupIdemError?.code}`
    );

    // TEST 11: Negative amount rejected by Mongoose validation
    let negativeAmountError = null;
    try {
      await PaymentTransaction.create({
        user: userTest._id,
        plan: 'bronze',
        amount: -100,
      });
    } catch (err) {
      negativeAmountError = err;
    }

    assert(
      negativeAmountError !== null &&
      negativeAmountError.errors?.amount !== undefined,
      'Test 11: Negative transaction amount is strictly rejected by schema validation',
      `Msg=${negativeAmountError?.message}`
    );

    // -------------------------------------------------------------------------
    // SECTION 4: UserSubscription Model Backward Compatibility & Extension
    // -------------------------------------------------------------------------
    console.log('\n📌 Section 4: UserSubscription Model Backward Compatibility');

    // TEST 12: Existing legacy subscription record format remains 100% valid
    const legacySub = await UserSubscription.create({
      user: userTest._id,
      plan: 'silver',
      status: 'active',
      startDate: new Date(Date.now() - 5 * 24 * 60 * 60 * 1000),
      endDate: new Date(Date.now() + 25 * 24 * 60 * 60 * 1000),
    });
    createdSubscriptions.push(legacySub);

    assert(
      legacySub.plan === 'silver' &&
      legacySub.status === 'active' &&
      legacySub.paymentProvider === 'none' &&
      legacySub.billingInterval === 'monthly' &&
      legacySub.currency === 'INR' &&
      legacySub.cancelAtCycleEnd === false,
      'Test 12: Legacy UserSubscription records persist cleanly with safe non-breaking defaults',
      `Plan=${legacySub.plan}, Provider=${legacySub.paymentProvider}, Interval=${legacySub.billingInterval}`
    );

    // TEST 13: Full Razorpay recurring subscription fields can be attached
    const razorpaySub = await UserSubscription.create({
      user: userTest._id,
      plan: 'gold',
      status: 'active',
      paymentProvider: 'razorpay',
      razorpayPlanId: `plan_gold_${testRunId}`,
      razorpaySubscriptionId: `sub_rzp_${testRunId}`,
      razorpayCustomerId: `cust_rzp_${testRunId}`,
      billingInterval: 'monthly',
      billingAmount: 29900,
      currency: 'INR',
      currentPeriodStart: new Date(),
      currentPeriodEnd: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
      nextBillingAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
      subscriptionStatus: 'active',
      cancelAtCycleEnd: false,
      lastPaymentId: `pay_rzp_${testRunId}`,
    });
    createdSubscriptions.push(razorpaySub);

    const razorpaySubTx = await PaymentTransaction.create({
      user: userTest._id,
      subscription: razorpaySub._id,
      plan: 'gold',
      amount: 29900,
      currency: 'INR',
      provider: 'razorpay',
      providerPaymentId: `pay_rzp_${testRunId}`,
      providerSubscriptionId: `sub_rzp_${testRunId}`,
      status: 'captured',
      signatureVerified: true,
    });
    createdTransactions.push(razorpaySubTx);

    assert(
      razorpaySub.paymentProvider === 'razorpay' &&
      razorpaySub.razorpayPlanId === `plan_gold_${testRunId}` &&
      razorpaySub.razorpaySubscriptionId === `sub_rzp_${testRunId}` &&
      razorpaySub.billingAmount === 29900 &&
      razorpaySub.subscriptionStatus === 'active',
      'Test 13: Extended Razorpay recurring subscription fields persist and index correctly',
      `Provider=${razorpaySub.paymentProvider}, SubId=${razorpaySub.razorpaySubscriptionId}, Amount=${razorpaySub.billingAmount}`
    );

    // TEST 14: getEffectiveUserSubscription continues to resolve active subscriptions seamlessly
    const effectiveSub = await getEffectiveUserSubscription(userTest._id);
    assert(
      effectiveSub.plan === 'gold' &&
      effectiveSub.isPaid === true &&
      effectiveSub.subscription._id.toString() === razorpaySub._id.toString(),
      'Test 14: getEffectiveUserSubscription resolves the highest active tier seamlessly (Gold)',
      `EffectivePlan=${effectiveSub.plan}, isPaid=${effectiveSub.isPaid}`
    );

    // -------------------------------------------------------------------------
    // SECTION 5: Razorpay Plan Mapping & Authoritative Pricing Service
    // -------------------------------------------------------------------------
    console.log('\n📌 Section 5: Razorpay Plan Mapping & Pricing Enforcement');

    // TEST 15: Authoritative pricing enforcement (backend calculation)
    const bronzeDetails = getAuthoritativeBillingDetails('bronze');
    const silverDetails = getAuthoritativeBillingDetails('silver');
    const goldDetails = getAuthoritativeBillingDetails('gold');

    assert(
      bronzeDetails.amountInPaise === 9900 &&
      bronzeDetails.priceInINR === 99 &&
      silverDetails.amountInPaise === 19900 &&
      silverDetails.priceInINR === 199 &&
      goldDetails.amountInPaise === 29900 &&
      goldDetails.priceInINR === 299,
      'Test 15: getAuthoritativeBillingDetails returns exact backend-controlled prices in INR and paise',
      `Bronze=${bronzeDetails.priceInINR}, Silver=${silverDetails.priceInINR}, Gold=${goldDetails.priceInINR}`
    );

    // TEST 16: Invalid plan input safely defaults to Free tier
    const invalidDetails = getAuthoritativeBillingDetails('hacked_premium_9999');
    assert(
      invalidDetails.plan === 'free' &&
      invalidDetails.amountInPaise === 0 &&
      invalidDetails.priceInINR === 0 &&
      invalidDetails.isPaid === false,
      'Test 16: Unrecognized client plan strings strictly fall back to Free (₹0, 0 paise)',
      `Plan=${invalidDetails.plan}, Price=${invalidDetails.priceInINR}`
    );

    // TEST 17: RazorpayPlanMapping database model persistence
    // Backup existing bronze mapping if present so test can verify isolated creation and uniqueness
    existingBronzeMapping = await RazorpayPlanMapping.findOne({ plan: 'bronze' }).lean();
    if (existingBronzeMapping) {
      await RazorpayPlanMapping.deleteOne({ _id: existingBronzeMapping._id });
    }

    const mappingBronze = await RazorpayPlanMapping.create({
      plan: 'bronze',
      razorpayPlanId: `plan_rzp_b_${testRunId}`,
      amountInPaise: 9900,
      currency: 'INR',
      billingPeriod: 'monthly',
      billingInterval: 1,
      mode: 'test',
    });
    createdMappings.push(mappingBronze);

    const savedEnvBronze = process.env.RAZORPAY_PLAN_ID_BRONZE;
    delete process.env.RAZORPAY_PLAN_ID_BRONZE;

    const resolvedPlanId = await getRazorpayPlanId('bronze');
    assert(
      resolvedPlanId === `plan_rzp_b_${testRunId}`,
      'Test 17: getRazorpayPlanId resolves persisted Razorpay Plan ID from MongoDB mapping',
      `ResolvedId=${resolvedPlanId}`
    );

    if (savedEnvBronze) {
      process.env.RAZORPAY_PLAN_ID_BRONZE = savedEnvBronze;
    }

    // TEST 18: Duplicate plan mapping rejected by unique index on plan
    let dupPlanMappingError = null;
    try {
      await RazorpayPlanMapping.create({
        plan: 'bronze',
        razorpayPlanId: `plan_rzp_b_duplicate`,
        amountInPaise: 9900,
      });
    } catch (err) {
      dupPlanMappingError = err;
    }

    assert(
      dupPlanMappingError !== null &&
      dupPlanMappingError.code === 11000,
      'Test 18: Duplicate plan mapping per tier is strictly blocked by unique index (prevents duplicate plan creation)',
      `ErrCode=${dupPlanMappingError?.code}`
    );

    // Restore genuine bronze mapping immediately after isolated model tests
    if (existingBronzeMapping) {
      await RazorpayPlanMapping.deleteOne({ _id: mappingBronze._id }).catch(() => {});
      await RazorpayPlanMapping.create({
        plan: existingBronzeMapping.plan,
        razorpayPlanId: existingBronzeMapping.razorpayPlanId,
        amountInPaise: existingBronzeMapping.amountInPaise,
        currency: existingBronzeMapping.currency,
        billingPeriod: existingBronzeMapping.billingPeriod,
        billingInterval: existingBronzeMapping.billingInterval,
        mode: existingBronzeMapping.mode,
        isVerified: existingBronzeMapping.isVerified,
        verifiedAt: existingBronzeMapping.verifiedAt,
        status: existingBronzeMapping.status,
      }).catch(() => {});
      existingBronzeMapping = null;
    }

    // -------------------------------------------------------------------------
    // SECTION 6: Verified Genuine Razorpay Test Plan Mappings & Placeholder Rejection
    // -------------------------------------------------------------------------
    console.log('\n📌 Section 6: Verified Genuine Razorpay Plan Mappings & Placeholder Rejection');

    // TEST 19: Genuine Bronze Plan Mapping verification
    const bronzeDbMapping = await RazorpayPlanMapping.findOne({ plan: 'bronze' }).lean();
    const bronzePlanConfig = getSubscriptionPlan('bronze');
    assert(
      bronzeDbMapping !== null &&
      bronzeDbMapping.razorpayPlanId === 'plan_U6Ebir7EHZC51d' &&
      bronzeDbMapping.amountInPaise === 9900 &&
      bronzeDbMapping.currency === 'INR' &&
      bronzeDbMapping.isVerified === true &&
      bronzeDbMapping.mode === 'test' &&
      bronzePlanConfig.dailyLimit === 10,
      'Test 19: Bronze plan is mapped to verified genuine Razorpay Plan ID (plan_U6Ebir7EHZC51d) at ₹99/mo (10 downloads/day)',
      `PlanId=${bronzeDbMapping?.razorpayPlanId}, Verified=${bronzeDbMapping?.isVerified}, Limit=${bronzePlanConfig.dailyLimit}`
    );

    // TEST 20: Genuine Silver Plan Mapping verification
    const silverDbMapping = await RazorpayPlanMapping.findOne({ plan: 'silver' }).lean();
    const silverPlanConfig = getSubscriptionPlan('silver');
    assert(
      silverDbMapping !== null &&
      silverDbMapping.razorpayPlanId === 'plan_U6EcbA6JblCLes' &&
      silverDbMapping.amountInPaise === 19900 &&
      silverDbMapping.currency === 'INR' &&
      silverDbMapping.isVerified === true &&
      silverDbMapping.mode === 'test' &&
      silverPlanConfig.dailyLimit === 50,
      'Test 20: Silver plan is mapped to verified genuine Razorpay Plan ID (plan_U6EcbA6JblCLes) at ₹199/mo (50 downloads/day)',
      `PlanId=${silverDbMapping?.razorpayPlanId}, Verified=${silverDbMapping?.isVerified}, Limit=${silverPlanConfig.dailyLimit}`
    );

    // TEST 21: Genuine Gold Plan Mapping verification
    const goldDbMapping = await RazorpayPlanMapping.findOne({ plan: 'gold' }).lean();
    const goldPlanConfig = getSubscriptionPlan('gold');
    assert(
      goldDbMapping !== null &&
      goldDbMapping.razorpayPlanId === 'plan_U6EcrilFc0NDZ8' &&
      goldDbMapping.amountInPaise === 29900 &&
      goldDbMapping.currency === 'INR' &&
      goldDbMapping.isVerified === true &&
      goldDbMapping.mode === 'test' &&
      goldPlanConfig.dailyLimit === null &&
      goldPlanConfig.isUnlimited === true,
      'Test 21: Gold plan is mapped to verified genuine Razorpay Plan ID (plan_U6EcrilFc0NDZ8) at ₹299/mo (Unlimited downloads/day)',
      `PlanId=${goldDbMapping?.razorpayPlanId}, Verified=${goldDbMapping?.isVerified}, isUnlimited=${goldPlanConfig.isUnlimited}`
    );

    // TEST 22: Placeholder helper correctly identifies placeholders vs genuine IDs
    assert(
      isPlaceholderPlanId('plan_test_bronze_9900') === true &&
      isPlaceholderPlanId('plan_bronze_placeholder') === true &&
      isPlaceholderPlanId('plan_test_gold_29900') === true &&
      isPlaceholderPlanId('plan_U6Ebir7EHZC51d') === false &&
      isPlaceholderPlanId('plan_U6EcbA6JblCLes') === false &&
      isPlaceholderPlanId('plan_U6EcrilFc0NDZ8') === false,
      'Test 22: isPlaceholderPlanId correctly discriminates between mock/placeholder IDs and genuine Razorpay Plan IDs',
      'Tested mock prefix, placeholder suffix and genuine IDs'
    );

    // TEST 23: Subscription creation strictly rejects placeholder plan IDs
    let placeholderSubError = null;
    try {
      await UserSubscription.create({
        user: userTest._id,
        plan: 'bronze',
        status: 'active',
        paymentProvider: 'razorpay',
        razorpayPlanId: 'plan_test_bronze_9900', // PLACEHOLDER ID!
      });
    } catch (err) {
      placeholderSubError = err;
    }

    assert(
      placeholderSubError !== null &&
      (placeholderSubError.message?.includes('placeholder') || placeholderSubError.errors?.razorpayPlanId),
      'Test 23: UserSubscription strictly blocks subscription creation using placeholder plan IDs',
      `ErrorMsg=${placeholderSubError?.message}`
    );

    // TEST 24: Subscription creation with genuine verified Razorpay Plan ID succeeds cleanly
    const genuineSub = await UserSubscription.create({
      user: userTest._id,
      plan: 'bronze',
      status: 'active',
      paymentProvider: 'razorpay',
      razorpayPlanId: 'plan_U6Ebir7EHZC51d', // GENUINE VERIFIED ID!
      billingAmount: 9900,
    });
    createdSubscriptions.push(genuineSub);

    assert(
      genuineSub._id &&
      genuineSub.razorpayPlanId === 'plan_U6Ebir7EHZC51d' &&
      genuineSub.billingAmount === 9900,
      'Test 24: UserSubscription creation succeeds with genuine verified Razorpay Plan ID',
      `SubId=${genuineSub._id}, PlanId=${genuineSub.razorpayPlanId}`
    );

    // TEST 25: getVerifiedRazorpayPlanId returns genuine verified plan IDs and rejects invalid/placeholder
    const verifiedBronzeId = await getVerifiedRazorpayPlanId('bronze');
    const verifiedSilverId = await getVerifiedRazorpayPlanId('silver');
    const verifiedGoldId = await getVerifiedRazorpayPlanId('gold');

    assert(
      verifiedBronzeId === 'plan_U6Ebir7EHZC51d' &&
      verifiedSilverId === 'plan_U6EcbA6JblCLes' &&
      verifiedGoldId === 'plan_U6EcrilFc0NDZ8',
      'Test 25: getVerifiedRazorpayPlanId resolves all three verified genuine plan IDs',
      `Bronze=${verifiedBronzeId}, Silver=${verifiedSilverId}, Gold=${verifiedGoldId}`
    );

  } catch (err) {
    console.error('❌ Exception in Step 1 test execution:', err);
    failedTests++;
  } finally {
    // -------------------------------------------------------------------------
    // Cleanup Test Records
    // -------------------------------------------------------------------------
    console.log('\n🧹 Cleaning up test artifacts...');
    try {
      for (const u of createdUsers) {
        await User.deleteOne({ _id: u._id }).catch(() => {});
      }
      for (const s of createdSubscriptions) {
        await UserSubscription.deleteOne({ _id: s._id }).catch(() => {});
      }
      for (const t of createdTransactions) {
        await PaymentTransaction.deleteOne({ _id: t._id }).catch(() => {});
      }
      for (const m of createdMappings) {
        await RazorpayPlanMapping.deleteOne({ _id: m._id }).catch(() => {});
      }
      if (existingBronzeMapping) {
        await RazorpayPlanMapping.create({
          plan: existingBronzeMapping.plan,
          razorpayPlanId: existingBronzeMapping.razorpayPlanId,
          amountInPaise: existingBronzeMapping.amountInPaise,
          currency: existingBronzeMapping.currency,
          billingPeriod: existingBronzeMapping.billingPeriod,
          billingInterval: existingBronzeMapping.billingInterval,
          mode: existingBronzeMapping.mode,
        }).catch(() => {});
      }
      console.log('  Clean up completed.');
    } catch (cleanErr) {
      console.error('Error during cleanup:', cleanErr.message);
    }
  }

  console.log('\n========================================================================');
  console.log(`📊 STEP 1 TEST SUMMARY: ${passedTests} PASSED, ${failedTests} FAILED (TOTAL: ${passedTests + failedTests})`);
  console.log('========================================================================\n');

  if (failedTests > 0) {
    process.exit(1);
  } else {
    process.exit(0);
  }
}

runStep1TestSuite();
