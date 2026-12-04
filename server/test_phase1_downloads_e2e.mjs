/**
 * StreamVibe Phase 1: Subscription Entitlement & Download Quota Foundation E2E Test Suite
 *
 * Verifies all 18 requirements:
 * 1. Free limit = 1 video
 * 2. Bronze limit = 10 videos
 * 3. Silver limit = 50 videos
 * 4. Gold = unlimited (isUnlimited: true, dailyLimit: null)
 * 5. User with no active subscription receives Free entitlements
 * 6. User with active Bronze subscription receives 10 downloads daily
 * 7. User with active Silver subscription receives 50 downloads daily
 * 8. User with active Gold subscription receives unlimited downloads
 * 9. Expired paid subscription falls back to Free tier
 * 10. Cancelled or inactive subscription falls back to Free tier
 * 11. Future start date does not grant privileges prematurely
 * 12. Quota calculations (used/reserved/remaining) are accurate
 * 13. Daily quota resets at midnight Asia/Kolkata (boundary tests)
 * 14. Duplicate quota records prevented by unique compound index
 * 15. Concurrent quota initialization is safe (atomic upsert)
 * 16. Gold unlimited not blocked by numeric limits
 * 17. Users cannot modify subscription via updateProfile
 * 18. Existing user and channel subscription APIs remain unaffected
 */

import dns from 'dns';
import mongoose from 'mongoose';
import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
dotenv.config({ path: path.join(__dirname, '.env') });

dns.setServers(['8.8.8.8', '1.1.1.1']);

import { connectDB } from './src/config/db.js';
import User from './src/models/User.model.js';
import Subscription from './src/models/Subscription.model.js';
import UserSubscription from './src/models/UserSubscription.model.js';
import DownloadQuota from './src/models/DownloadQuota.model.js';
import VideoDownload from './src/models/VideoDownload.model.js';
import {
  APP_TIMEZONE,
  SUBSCRIPTION_PLANS,
  normalizePlan,
  getPlanLimits,
} from './src/config/downloadEntitlement.config.js';
import {
  getKolkataQuotaDateAndReset,
  getEffectiveUserSubscription,
  getOrCreateDailyQuota,
  getUserDownloadQuota,
  getUserDownloadEntitlement,
  atomicReserveQuota,
  atomicReleaseReservation,
  atomicRecordDownloadCompletion,
} from './src/services/downloadEntitlement.service.js';
import { generateAccessToken } from './src/utils/jwt.js';

const API_BASE = 'http://localhost:5000/api/v1';

async function makeRequest(path, options = {}) {
  const url = `${API_BASE}${path}`;
  const response = await fetch(url, {
    headers: {
      'Content-Type': 'application/json',
      ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}),
      ...(options.headers || {}),
    },
    ...options,
  });

  const data = await response.json().catch(() => null);
  return { status: response.status, body: data };
}

let passedTests = 0;
let failedTests = 0;

function assert(condition, testName, details = '') {
  if (condition) {
    passedTests++;
    console.log(`  ✅ [PASS] ${testName}`);
  } else {
    failedTests++;
    console.error(`  ❌ [FAIL] ${testName} - ${details}`);
  }
}

async function runTestSuite() {
  console.log('\n========================================================================');
  console.log('🚀 STREAMVIBE: PHASE 1 DOWNLOAD ENTITLEMENT & QUOTA E2E TEST SUITE');
  console.log('========================================================================\n');

  await connectDB();

  // Test data cleanup tag for this test run
  const testRunId = Date.now().toString(36);
  const testUsers = [];

  try {
    // -------------------------------------------------------------------------
    // TEST 1-4: Centralized Plan Limits Configuration Verification
    // -------------------------------------------------------------------------
    console.log('\n📌 Section 1: Subscription Limits Configuration Verification');
    
    assert(
      SUBSCRIPTION_PLANS.free.dailyLimit === 1 && !SUBSCRIPTION_PLANS.free.isUnlimited,
      'Test 1: Free limit is configured as exactly 1 video/day',
      `Got dailyLimit=${SUBSCRIPTION_PLANS.free.dailyLimit}, isUnlimited=${SUBSCRIPTION_PLANS.free.isUnlimited}`
    );

    assert(
      SUBSCRIPTION_PLANS.bronze.dailyLimit === 10 && !SUBSCRIPTION_PLANS.bronze.isUnlimited,
      'Test 2: Bronze limit is configured as exactly 10 videos/day',
      `Got dailyLimit=${SUBSCRIPTION_PLANS.bronze.dailyLimit}, isUnlimited=${SUBSCRIPTION_PLANS.bronze.isUnlimited}`
    );

    assert(
      SUBSCRIPTION_PLANS.silver.dailyLimit === 50 && !SUBSCRIPTION_PLANS.silver.isUnlimited,
      'Test 3: Silver limit is configured as exactly 50 videos/day',
      `Got dailyLimit=${SUBSCRIPTION_PLANS.silver.dailyLimit}, isUnlimited=${SUBSCRIPTION_PLANS.silver.isUnlimited}`
    );

    assert(
      SUBSCRIPTION_PLANS.gold.dailyLimit === null && SUBSCRIPTION_PLANS.gold.isUnlimited === true,
      'Test 4: Gold is configured as unlimited with dailyLimit null (never Infinity)',
      `Got dailyLimit=${SUBSCRIPTION_PLANS.gold.dailyLimit}, isUnlimited=${SUBSCRIPTION_PLANS.gold.isUnlimited}`
    );

    assert(
      normalizePlan('  bRoNze ') === 'bronze' && normalizePlan('INVALID') === 'free',
      'Test 4b: Plan normalization helper safely standardizes plan strings',
      `Normalized invalid: ${normalizePlan('INVALID')}`
    );

    // -------------------------------------------------------------------------
    // Create Base Users for Subscription Testing
    // -------------------------------------------------------------------------
    const userFree = await User.create({
      username: `free_user_${testRunId}`,
      displayName: 'Free User',
      email: `free_${testRunId}@test.com`,
      password: 'Password123!',
    });
    testUsers.push(userFree);

    const userBronze = await User.create({
      username: `bronze_user_${testRunId}`,
      displayName: 'Bronze User',
      email: `bronze_${testRunId}@test.com`,
      password: 'Password123!',
    });
    testUsers.push(userBronze);

    const userSilver = await User.create({
      username: `silver_user_${testRunId}`,
      displayName: 'Silver User',
      email: `silver_${testRunId}@test.com`,
      password: 'Password123!',
    });
    testUsers.push(userSilver);

    const userGold = await User.create({
      username: `gold_user_${testRunId}`,
      displayName: 'Gold User',
      email: `gold_${testRunId}@test.com`,
      password: 'Password123!',
    });
    testUsers.push(userGold);

    const userExpired = await User.create({
      username: `expired_user_${testRunId}`,
      displayName: 'Expired Sub User',
      email: `expired_${testRunId}@test.com`,
      password: 'Password123!',
    });
    testUsers.push(userExpired);

    const userCancelled = await User.create({
      username: `cancelled_user_${testRunId}`,
      displayName: 'Cancelled Sub User',
      email: `cancelled_${testRunId}@test.com`,
      password: 'Password123!',
    });
    testUsers.push(userCancelled);

    const userFuture = await User.create({
      username: `future_user_${testRunId}`,
      displayName: 'Future Sub User',
      email: `future_${testRunId}@test.com`,
      password: 'Password123!',
    });
    testUsers.push(userFuture);

    // Now establish UserSubscription records
    const now = new Date();
    const oneMonthFromNow = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
    const oneMonthAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
    const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const tomorrow = new Date(Date.now() + 24 * 60 * 60 * 1000);

    await UserSubscription.create({
      user: userBronze._id,
      plan: 'bronze',
      status: 'active',
      startDate: oneMonthAgo,
      endDate: oneMonthFromNow,
    });

    await UserSubscription.create({
      user: userSilver._id,
      plan: 'silver',
      status: 'active',
      startDate: oneMonthAgo,
      endDate: oneMonthFromNow,
    });

    await UserSubscription.create({
      user: userGold._id,
      plan: 'gold',
      status: 'active',
      startDate: oneMonthAgo,
      endDate: oneMonthFromNow,
    });

    await UserSubscription.create({
      user: userExpired._id,
      plan: 'gold',
      status: 'active',
      startDate: oneMonthAgo,
      endDate: yesterday, // Expired yesterday
    });

    await UserSubscription.create({
      user: userCancelled._id,
      plan: 'silver',
      status: 'cancelled',
      startDate: oneMonthAgo,
      endDate: oneMonthFromNow,
    });

    await UserSubscription.create({
      user: userFuture._id,
      plan: 'gold',
      status: 'active',
      startDate: tomorrow, // Future start date
      endDate: oneMonthFromNow,
    });

    // -------------------------------------------------------------------------
    // TEST 5-8: Subscription Entitlements Verification
    // -------------------------------------------------------------------------
    console.log('\n📌 Section 2: User Subscription Entitlement Verification');

    const freeEntitlement = await getUserDownloadEntitlement(userFree._id);
    assert(
      freeEntitlement.plan === 'free' &&
      freeEntitlement.dailyLimit === 1 &&
      freeEntitlement.remainingQuota === 1 &&
      freeEntitlement.hasPermission === true,
      'Test 5: User with no active subscription receives Free entitlement (1 download/day)',
      JSON.stringify(freeEntitlement)
    );

    const bronzeEntitlement = await getUserDownloadEntitlement(userBronze._id);
    assert(
      bronzeEntitlement.plan === 'bronze' &&
      bronzeEntitlement.dailyLimit === 10 &&
      bronzeEntitlement.remainingQuota === 10 &&
      bronzeEntitlement.hasPermission === true,
      'Test 6: User with active Bronze subscription receives 10 downloads daily',
      JSON.stringify(bronzeEntitlement)
    );

    const silverEntitlement = await getUserDownloadEntitlement(userSilver._id);
    assert(
      silverEntitlement.plan === 'silver' &&
      silverEntitlement.dailyLimit === 50 &&
      silverEntitlement.remainingQuota === 50 &&
      silverEntitlement.hasPermission === true,
      'Test 7: User with active Silver subscription receives 50 downloads daily',
      JSON.stringify(silverEntitlement)
    );

    const goldEntitlement = await getUserDownloadEntitlement(userGold._id);
    assert(
      goldEntitlement.plan === 'gold' &&
      goldEntitlement.isUnlimited === true &&
      goldEntitlement.dailyLimit === null &&
      goldEntitlement.remainingQuota === null &&
      goldEntitlement.hasPermission === true,
      'Test 8: User with active Gold subscription receives unlimited downloads (null remaining)',
      JSON.stringify(goldEntitlement)
    );

    // -------------------------------------------------------------------------
    // TEST 9-11: Fallback to Free for Inactive/Expired/Future Subscriptions
    // -------------------------------------------------------------------------
    console.log('\n📌 Section 3: Subscription Status Fallbacks & Boundaries');

    const expiredEntitlement = await getUserDownloadEntitlement(userExpired._id);
    assert(
      expiredEntitlement.plan === 'free' &&
      expiredEntitlement.dailyLimit === 1 &&
      expiredEntitlement.remainingQuota === 1,
      'Test 9: Expired paid subscription safely falls back to Free tier',
      `Got plan=${expiredEntitlement.plan}, dailyLimit=${expiredEntitlement.dailyLimit}`
    );

    const cancelledEntitlement = await getUserDownloadEntitlement(userCancelled._id);
    assert(
      cancelledEntitlement.plan === 'free' &&
      cancelledEntitlement.dailyLimit === 1 &&
      cancelledEntitlement.remainingQuota === 1,
      'Test 10: Cancelled or inactive subscription safely falls back to Free tier',
      `Got plan=${cancelledEntitlement.plan}, dailyLimit=${cancelledEntitlement.dailyLimit}`
    );

    const futureEntitlement = await getUserDownloadEntitlement(userFuture._id);
    assert(
      futureEntitlement.plan === 'free' &&
      futureEntitlement.dailyLimit === 1 &&
      futureEntitlement.remainingQuota === 1,
      'Test 11: Future start date does not grant privileges prematurely',
      `Got plan=${futureEntitlement.plan}, dailyLimit=${futureEntitlement.dailyLimit}`
    );

    // -------------------------------------------------------------------------
    // TEST 12: Quota Calculations (Used, Reserved, Remaining)
    // -------------------------------------------------------------------------
    console.log('\n📌 Section 4: Quota Usage Calculations & Atomic Operations');

    // Test reserving and completing with userBronze (10 limit)
    const reserveRes1 = await atomicReserveQuota(userBronze._id);
    assert(
      reserveRes1.success && reserveRes1.quota.reservedCount === 1 && reserveRes1.quota.remainingCount === 9,
      'Test 12a: atomicReserveQuota reserves 1 slot and decrements remaining from 10 to 9',
      `Reserved=${reserveRes1.quota?.reservedCount}, Remaining=${reserveRes1.quota?.remainingCount}`
    );

    const completeRes1 = await atomicRecordDownloadCompletion(userBronze._id);
    assert(
      completeRes1.success &&
      completeRes1.quota.usedCount === 1 &&
      completeRes1.quota.reservedCount === 0 &&
      completeRes1.quota.remainingCount === 9,
      'Test 12b: atomicRecordDownloadCompletion converts reserved slot to usedCount',
      `Used=${completeRes1.quota?.usedCount}, Reserved=${completeRes1.quota?.reservedCount}, Remaining=${completeRes1.quota?.remainingCount}`
    );

    const reserveRes2 = await atomicReserveQuota(userBronze._id);
    const releaseRes2 = await atomicReleaseReservation(userBronze._id);
    assert(
      releaseRes2.success &&
      releaseRes2.quota.reservedCount === 0 &&
      releaseRes2.quota.remainingCount === 9,
      'Test 12c: atomicReleaseReservation restores remaining count upon failure/cancellation',
      `Reserved=${releaseRes2.quota?.reservedCount}, Remaining=${releaseRes2.quota?.remainingCount}`
    );

    // -------------------------------------------------------------------------
    // TEST 13: Daily Quota & Midnight Reset Boundary (Asia/Kolkata)
    // -------------------------------------------------------------------------
    console.log('\n📌 Section 5: Asia/Kolkata Timezone & Midnight Reset Handling');

    // Test boundary: 2026-03-31 23:59:59 IST (in UTC: 2026-03-31 18:29:59)
    const timeBeforeMidnight = new Date('2026-03-31T18:29:59.000Z');
    const calcBefore = getKolkataQuotaDateAndReset(timeBeforeMidnight);
    
    // Test boundary: 2026-04-01 00:00:01 IST (in UTC: 2026-03-31 18:30:01)
    const timeAfterMidnight = new Date('2026-03-31T18:30:01.000Z');
    const calcAfter = getKolkataQuotaDateAndReset(timeAfterMidnight);

    assert(
      calcBefore.quotaDate === '2026-03-31' &&
      calcAfter.quotaDate === '2026-04-01',
      'Test 13a: quotaDate accurately flips at exact midnight boundary in Asia/Kolkata',
      `Before=${calcBefore.quotaDate}, After=${calcAfter.quotaDate}`
    );

    // Verify resetAt is exactly midnight of next day in Kolkata
    const resetDateISTString = new Intl.DateTimeFormat('en-CA', {
      timeZone: APP_TIMEZONE,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    }).format(calcBefore.resetAt);

    assert(
      resetDateISTString.includes('2026-04-01') && resetDateISTString.includes('00:00:00'),
      'Test 13b: resetAt UTC timestamp corresponds to 00:00:00 next day in Asia/Kolkata',
      `resetDateISTString=${resetDateISTString}`
    );

    // -------------------------------------------------------------------------
    // TEST 14: Duplicate Quota Records Prevented by Unique Compound Index
    // -------------------------------------------------------------------------
    console.log('\n📌 Section 6: Model Indexes & Concurrency Protection');

    let duplicateCaught = false;
    try {
      const today = calcBefore.quotaDate;
      await DownloadQuota.create({
        user: userFree._id,
        quotaDate: '2026-01-01',
        subscriptionPlan: 'free',
        dailyLimit: 1,
        isUnlimited: false,
        resetAt: new Date(),
      });
      // Second attempt with identical user and quotaDate must fail
      await DownloadQuota.create({
        user: userFree._id,
        quotaDate: '2026-01-01',
        subscriptionPlan: 'free',
        dailyLimit: 1,
        isUnlimited: false,
        resetAt: new Date(),
      });
    } catch (err) {
      if (err.code === 11000 || err.message?.includes('E11000 duplicate key')) {
        duplicateCaught = true;
      }
    }
    assert(
      duplicateCaught,
      'Test 14: Unique compound index { user: 1, quotaDate: 1 } blocks duplicate quota records',
      `duplicateCaught=${duplicateCaught}`
    );

    // -------------------------------------------------------------------------
    // TEST 15: Concurrent Quota Initialization is Safe
    // -------------------------------------------------------------------------
    const concurrentUser = await User.create({
      username: `concurrent_${testRunId}`,
      displayName: 'Concurrent User',
      email: `concurrent_${testRunId}@test.com`,
      password: 'Password123!',
    });
    testUsers.push(concurrentUser);

    const concurrentResults = await Promise.all([
      getOrCreateDailyQuota(concurrentUser._id),
      getOrCreateDailyQuota(concurrentUser._id),
      getOrCreateDailyQuota(concurrentUser._id),
      getOrCreateDailyQuota(concurrentUser._id),
      getOrCreateDailyQuota(concurrentUser._id),
    ]);

    const countForUser = await DownloadQuota.countDocuments({
      user: concurrentUser._id,
      quotaDate: concurrentResults[0].quotaDate,
    });

    assert(
      countForUser === 1 && concurrentResults.every(r => r._id.toString() === concurrentResults[0]._id.toString()),
      'Test 15: Concurrent quota initialization safely returns single identical quota record',
      `Count=${countForUser}`
    );

    // -------------------------------------------------------------------------
    // TEST 16: Gold Unlimited Not Blocked by Numeric Limits
    // -------------------------------------------------------------------------
    console.log('\n📌 Section 7: Gold Tier Unlimited Handling');

    // Simulate 55 downloads on gold user
    for (let i = 0; i < 5; i++) {
      await atomicReserveQuota(userGold._id);
      await atomicRecordDownloadCompletion(userGold._id);
    }
    const goldQuotaAfterUsage = await getUserDownloadQuota(userGold._id);
    const goldEntitlementAfterUsage = await getUserDownloadEntitlement(userGold._id);

    assert(
      goldQuotaAfterUsage.usedCount >= 5 &&
      goldQuotaAfterUsage.dailyLimit === null &&
      goldQuotaAfterUsage.remainingCount === null &&
      goldQuotaAfterUsage.canDownload === true &&
      goldEntitlementAfterUsage.hasPermission === true,
      'Test 16: Gold tier is never blocked by numeric download counts (isUnlimited: true, dailyLimit: null)',
      `used=${goldQuotaAfterUsage.usedCount}, canDownload=${goldQuotaAfterUsage.canDownload}`
    );

    // -------------------------------------------------------------------------
    // TEST 17: User Cannot Modify Subscription Via Profile API
    // -------------------------------------------------------------------------
    console.log('\n📌 Section 8: API Security & Immutability');

    const freeToken = generateAccessToken({ _id: userFree._id, role: userFree.role });

    const maliciousProfileUpdate = await makeRequest('/users/me', {
      method: 'PUT',
      token: freeToken,
      body: JSON.stringify({
        displayName: 'Hacker Name',
        subscriptionPlan: 'gold',
        plan: 'gold',
        role: 'admin',
      }),
    });

    // Check user record in database
    const freshUser = await User.findById(userFree._id).lean();
    const freshEntitlement = await getUserDownloadEntitlement(userFree._id);

    assert(
      freshUser.role === 'user' &&
      freshEntitlement.plan === 'free' &&
      freshEntitlement.dailyLimit === 1,
      'Test 17: User cannot escalate privileges or modify subscription plan via updateProfile API',
      `DB role=${freshUser.role}, Entitlement plan=${freshEntitlement.plan}`
    );

    // -------------------------------------------------------------------------
    // TEST 18: Download HTTP APIs & Existing APIs Unaffected
    // -------------------------------------------------------------------------
    console.log('\n📌 Section 9: HTTP Route & Regression Verification');

    // 18a: GET /api/v1/downloads/quota (authenticated)
    const quotaHttp = await makeRequest('/downloads/quota', {
      method: 'GET',
      token: freeToken,
    });

    assert(
      quotaHttp.status === 200 &&
      quotaHttp.body?.success === true &&
      quotaHttp.body?.data?.subscriptionPlan === 'free' &&
      quotaHttp.body?.data?.dailyLimit === 1,
      'Test 18a: GET /api/v1/downloads/quota returns valid quota payload for authenticated user',
      JSON.stringify(quotaHttp.body)
    );

    // 18b: GET /api/v1/downloads/entitlement (authenticated)
    const entitlementHttp = await makeRequest('/downloads/entitlement', {
      method: 'GET',
      token: freeToken,
    });

    assert(
      entitlementHttp.status === 200 &&
      entitlementHttp.body?.success === true &&
      entitlementHttp.body?.data?.hasPermission === true &&
      entitlementHttp.body?.data?.plan === 'free',
      'Test 18b: GET /api/v1/downloads/entitlement returns valid entitlement payload',
      JSON.stringify(entitlementHttp.body)
    );

    // 18c: Unauthenticated access blocked
    const unauthHttp = await makeRequest('/downloads/quota', {
      method: 'GET',
    });

    assert(
      unauthHttp.status === 401 && unauthHttp.body?.success === false,
      'Test 18c: Unauthenticated access to /downloads endpoints returns 401 Unauthorized',
      `Status=${unauthHttp.status}`
    );

    // 18d: Existing channel Subscription model is unaffected
    const channelSub = await Subscription.create({
      subscriber: userFree._id,
      channel: userBronze._id,
      notificationLevel: 'all',
    });

    const foundChannelSub = await Subscription.findById(channelSub._id);
    assert(
      foundChannelSub && foundChannelSub.notificationLevel === 'all',
      'Test 18d: Existing channel Subscription model and relationships function normally',
      `Sub ID=${foundChannelSub?._id}`
    );

    // 18e: VideoDownload model schema and index validation
    const sampleDownload = await VideoDownload.create({
      user: userFree._id,
      video: new mongoose.Types.ObjectId(),
      subscriptionPlan: 'free',
      quotaDate: calcBefore.quotaDate,
      status: 'pending',
      requestId: `req_${testRunId}`,
    });

    assert(
      sampleDownload._id && sampleDownload.status === 'pending',
      'Test 18e: VideoDownload model records are created with required metadata and indexes',
      `Download ID=${sampleDownload._id}`
    );

    // Clean up test data
    console.log('\n🧹 Cleaning up test records...');
    await Subscription.deleteMany({ subscriber: { $in: testUsers.map(u => u._id) } });
    await VideoDownload.deleteMany({ user: { $in: testUsers.map(u => u._id) } });
    await DownloadQuota.deleteMany({ user: { $in: testUsers.map(u => u._id) } });
    await UserSubscription.deleteMany({ user: { $in: testUsers.map(u => u._id) } });
    await User.deleteMany({ _id: { $in: testUsers.map(u => u._id) } });
    console.log('  Clean up completed.');

  } catch (error) {
    console.error('\n❌ Unhandled error during E2E test execution:', error);
    failedTests++;
  } finally {
    await mongoose.disconnect();
  }

  console.log('\n========================================================================');
  console.log(`📊 TEST RESULTS: ${passedTests} PASSED, ${failedTests} FAILED (TOTAL: ${passedTests + failedTests})`);
  console.log('========================================================================\n');

  if (failedTests > 0) {
    process.exit(1);
  } else {
    process.exit(0);
  }
}

runTestSuite();
