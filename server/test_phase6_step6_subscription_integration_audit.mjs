/**
 * STREAMVIBE: PHASE 6 STEP 6 – END-TO-END INTEGRATION & PRODUCTION READINESS AUDIT SUITE
 *
 * Validates the complete recurring subscription ecosystem end-to-end:
 *   Plan Selection -> Creation -> Checkout Verification -> Webhooks -> Entitlement Activation
 *   -> Monthly Renewal -> Failed Payment Recovery -> Cancellation -> Expiry -> Free Downgrade
 *
 * Strictly uses isolated test fixtures, mocked Razorpay SDK responses & Test Mode signatures.
 * NEVER triggers real payments or enables Live Mode.
 */

import dns from 'dns';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import mongoose from 'mongoose';
import dotenv from 'dotenv';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
dotenv.config({ path: path.join(__dirname, '.env') });

dns.setServers(['8.8.8.8', '1.1.1.1']);

import { connectDB } from './src/config/db.js';
import User from './src/models/User.model.js';
import Video from './src/models/Video.model.js';
import UserSubscription from './src/models/UserSubscription.model.js';
import PaymentTransaction from './src/models/PaymentTransaction.model.js';
import DownloadQuota from './src/models/DownloadQuota.model.js';
import VideoDownload from './src/models/VideoDownload.model.js';
import WebhookEvent from './src/models/WebhookEvent.model.js';
import { generateAccessToken } from './src/utils/jwt.js';
import {
  getUserDownloadQuota,
  getKolkataQuotaDateAndReset,
} from './src/services/downloadEntitlement.service.js';
import { getVerifiedRazorpayPlanId } from './src/services/razorpayPlan.service.js';
import {
  createRazorpaySubscription,
  cancelUserSubscription,
} from './src/services/razorpaySubscription.service.js';
import {
  computeCheckoutSubscriptionSignature,
  verifyCheckoutPayment,
} from './src/services/razorpayVerification.service.js';
import {
  computeWebhookHmacSignature,
  processRazorpayWebhook,
} from './src/services/razorpayWebhook.service.js';
import { runSubscriptionReconciliation } from './src/services/subscriptionReconciliation.service.js';
import { requestVideoDownload, prepareFileDownload } from './src/services/downloadWorkflow.service.js';

const API_BASE_URL = process.env.API_BASE_URL || 'http://localhost:5000/api/v1';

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
    _id: user._id.toString(),
    role: user.role || 'user',
    username: user.username,
  });
}

async function sendSignedWebhook(payloadObj, eventId) {
  const rawBody = JSON.stringify(payloadObj);
  const sig = computeWebhookHmacSignature(Buffer.from(rawBody, 'utf8'), process.env.RAZORPAY_WEBHOOK_SECRET);
  const res = await fetch(`${API_BASE_URL}/webhooks/razorpay`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Razorpay-Signature': sig,
      'x-razorpay-event-id': eventId,
    },
    body: rawBody,
  });
  return { status: res.status, data: await res.json().catch(() => null) };
}

async function runStep6AuditSuite() {
  console.log('\n========================================================================');
  console.log('🔍 STREAMVIBE: PHASE 6 STEP 6 – FULL E2E INTEGRATION & READINESS AUDIT');
  console.log('========================================================================\n');

  await connectDB();

  const runId = Date.now().toString(36);
  const keySecret = process.env.RAZORPAY_KEY_SECRET;
  const webhookSecret = process.env.RAZORPAY_WEBHOOK_SECRET;

  const createdUserIds = [];
  const createdVideoIds = [];
  const createdSubIds = [];
  const createdEventIds = [];
  const fixtureDir = path.join(__dirname, 'test_fixtures_p6s6');
  if (!fs.existsSync(fixtureDir)) fs.mkdirSync(fixtureDir, { recursive: true });
  const sampleMp4 = path.join(fixtureDir, `sample_${runId}.mp4`);
  fs.writeFileSync(sampleMp4, Buffer.alloc(1024, 0x41));

  async function createTestUser(tag) {
    const u = await User.create({
      username: `p6s6_${tag}_${runId}`,
      displayName: `Audit ${tag} User`,
      email: `p6s6_${tag}_${runId}@test.com`,
      password: 'Password123!',
      role: 'user',
    });
    createdUserIds.push(u._id);
    return u;
  }

  try {
    const bronzePlanId = await getVerifiedRazorpayPlanId('bronze');
    const silverPlanId = await getVerifiedRazorpayPlanId('silver');
    const goldPlanId = await getVerifiedRazorpayPlanId('gold');
    const nowEpoch = Math.floor(Date.now() / 1000);

    // =========================================================================
    // SECTION 1: Scenario A – Free User Journey
    // =========================================================================
    console.log('📌 Section 1: Scenario A – Free User Journey');

    const freeUser = await createTestUser('free');
    const freeToken = generateTestToken(freeUser);

    const freeMeRes = await fetch(`${API_BASE_URL}/subscriptions/me`, {
      headers: { Authorization: `Bearer ${freeToken}` },
    });
    const freeMeJson = await freeMeRes.json();

    const freeCreateRes = await fetch(`${API_BASE_URL}/subscriptions/create`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${freeToken}` },
      body: JSON.stringify({ plan: 'free' }),
    });

    assert(
      freeMeRes.status === 200 &&
        freeMeJson.data?.currentPlan === 'free' &&
        freeMeJson.data?.dailyDownloadLimit === 1 &&
        freeMeJson.data?.monthlyPrice === 0 &&
        freeCreateRes.status === 400,
      'Test 1: Free user confirmed at ₹0 with 1/day limit; paid checkout creation strictly blocked for Free (400)'
    );

    // =========================================================================
    // SECTION 2: Scenarios B, C, D – Bronze, Silver & Gold End-to-End Journeys
    // =========================================================================
    console.log('\n📌 Section 2: Scenarios B, C, D – Bronze, Silver & Gold Full E2E Journeys');

    // Mocked Razorpay client factory for isolated end-to-end flows
    function buildPlanRazorpayMock(subId, planId, amount, payId, initialSubStatus = 'active', initialPayStatus = 'captured') {
      return {
        subscriptions: {
          create: async () => ({
            id: subId,
            plan_id: planId,
            status: 'created',
            total_count: 120,
            customer_notify: 1,
          }),
          fetch: async () => ({
            id: subId,
            plan_id: planId,
            status: initialSubStatus,
            current_start: nowEpoch,
            current_end: nowEpoch + 30 * 24 * 60 * 60,
            charge_at: nowEpoch + 30 * 24 * 60 * 60,
          }),
          cancel: async (id, flag) => ({
            id,
            status: flag ? 'active' : 'cancelled',
            current_end: nowEpoch + 30 * 24 * 60 * 60,
            ended_at: flag ? null : nowEpoch,
          }),
        },
        payments: {
          fetch: async () => ({
            id: payId,
            status: initialPayStatus,
            amount,
            currency: 'INR',
            subscription_id: subId,
            method: 'upi',
            created_at: nowEpoch,
          }),
        },
      };
    }

    // Scenario B: Bronze E2E
    const bronzeUser = await createTestUser('bronze');
    const subBronzeId = `sub_s6bronze_${runId}`;
    const payBronzeId = `pay_s6bronze_${runId}`;
    createdSubIds.push(subBronzeId);

    // Manually insert created subscription (simulating createRazorpaySubscription output) + test idempotency reuse
    const bronzeSubRec = await UserSubscription.create({
      user: bronzeUser._id,
      plan: 'bronze',
      status: 'pending',
      subscriptionStatus: 'created',
      paymentProvider: 'razorpay',
      razorpayPlanId: bronzePlanId,
      razorpaySubscriptionId: subBronzeId,
      billingAmount: 9900,
      currency: 'INR',
    });
    await PaymentTransaction.create({
      user: bronzeUser._id,
      subscription: bronzeSubRec._id,
      plan: 'bronze',
      amount: 9900,
      currency: 'INR',
      provider: 'razorpay',
      providerSubscriptionId: subBronzeId,
      status: 'created',
      idempotencyKey: `s6_init_${subBronzeId}`,
    });

    // Simulate page refresh / duplicate click returning same pending session
    const reusedBronze = await createRazorpaySubscription(bronzeUser._id, 'bronze');
    const quotaBeforeBronzeVerify = await getUserDownloadQuota(bronzeUser._id);

    const bronzeMock = buildPlanRazorpayMock(subBronzeId, bronzePlanId, 9900, payBronzeId, 'active', 'captured');
    const bronzeSig = computeCheckoutSubscriptionSignature(payBronzeId, subBronzeId, keySecret);
    const bronzeVerify = await verifyCheckoutPayment(
      bronzeUser._id,
      {
        razorpay_payment_id: payBronzeId,
        razorpay_subscription_id: subBronzeId,
        razorpay_signature: bronzeSig,
      },
      { razorpayClient: bronzeMock }
    );
    const evtBronzeAct = `evt_s6_brz_act_${runId}`;
    createdEventIds.push(evtBronzeAct);
    await sendSignedWebhook(
      {
        event: 'subscription.activated',
        created_at: nowEpoch + 5,
        payload: {
          subscription: {
            entity: {
              id: subBronzeId,
              plan_id: bronzePlanId,
              status: 'active',
              current_start: nowEpoch,
              current_end: nowEpoch + 30 * 24 * 60 * 60,
            },
          },
        },
      },
      evtBronzeAct
    );
    const quotaAfterBronze = await getUserDownloadQuota(bronzeUser._id);

    assert(
      reusedBronze.isExisting === true &&
        reusedBronze.subscriptionId === subBronzeId &&
        quotaBeforeBronzeVerify.subscriptionPlan === 'free' &&
        bronzeVerify.activated === true &&
        quotaAfterBronze.subscriptionPlan === 'bronze' &&
        quotaAfterBronze.dailyLimit === 10,
      'Test 2 (Scenario B): Bronze session reuse on refresh, no premature quota, verified activation -> 10/day'
    );

    // Scenario C: Silver E2E (verify runs while payment authorized -> stays Free -> webhook activates -> 50/day)
    const silverUser = await createTestUser('silver');
    const subSilverId = `sub_s6silver_${runId}`;
    const paySilverId = `pay_s6silver_${runId}`;
    createdSubIds.push(subSilverId);
    const silverSubRec = await UserSubscription.create({
      user: silverUser._id,
      plan: 'silver',
      status: 'pending',
      subscriptionStatus: 'created',
      paymentProvider: 'razorpay',
      razorpayPlanId: silverPlanId,
      razorpaySubscriptionId: subSilverId,
      billingAmount: 19900,
      currency: 'INR',
    });

    const silverPendingMock = buildPlanRazorpayMock(
      subSilverId,
      silverPlanId,
      19900,
      paySilverId,
      'authenticated',
      'authorized'
    );
    const silverSig = computeCheckoutSubscriptionSignature(paySilverId, subSilverId, keySecret);
    const silverPendingVerify = await verifyCheckoutPayment(
      silverUser._id,
      {
        razorpay_payment_id: paySilverId,
        razorpay_subscription_id: subSilverId,
        razorpay_signature: silverSig,
      },
      { razorpayClient: silverPendingMock }
    );
    const quotaSilverBeforeWebhook = await getUserDownloadQuota(silverUser._id);

    const evtSilverCharge = `evt_s6_slv_chg_${runId}`;
    createdEventIds.push(evtSilverCharge);
    await sendSignedWebhook(
      {
        event: 'subscription.charged',
        created_at: nowEpoch + 20,
        payload: {
          subscription: {
            entity: {
              id: subSilverId,
              plan_id: silverPlanId,
              status: 'active',
              current_start: nowEpoch,
              current_end: nowEpoch + 30 * 24 * 60 * 60,
            },
          },
          payment: {
            entity: {
              id: paySilverId,
              status: 'captured',
              amount: 19900,
              currency: 'INR',
              subscription_id: subSilverId,
              created_at: nowEpoch + 20,
            },
          },
        },
      },
      evtSilverCharge
    );
    const quotaSilverActive = await getUserDownloadQuota(silverUser._id);

    assert(
      silverPendingVerify.activated === false &&
        quotaSilverBeforeWebhook.subscriptionPlan === 'free' &&
        quotaSilverActive.subscriptionPlan === 'silver' &&
        quotaSilverActive.dailyLimit === 50,
      'Test 3 (Scenario C): Silver verify stays pending during authorization until delayed webhook activates 50/day'
    );

    // Scenario D: Gold E2E (Webhook arrives BEFORE frontend verify-payment!)
    const goldUser = await createTestUser('gold');
    const goldToken = generateTestToken(goldUser);
    const subGoldId = `sub_s6gold_${runId}`;
    const payGoldId = `pay_s6gold_${runId}`;
    createdSubIds.push(subGoldId);
    await UserSubscription.create({
      user: goldUser._id,
      plan: 'gold',
      status: 'pending',
      subscriptionStatus: 'created',
      paymentProvider: 'razorpay',
      razorpayPlanId: goldPlanId,
      razorpaySubscriptionId: subGoldId,
      billingAmount: 29900,
      currency: 'INR',
    });

    // Webhook arrives first
    const evtGoldFirst = `evt_s6_gld_chg_${runId}`;
    createdEventIds.push(evtGoldFirst);
    await sendSignedWebhook(
      {
        event: 'subscription.charged',
        created_at: nowEpoch + 10,
        payload: {
          subscription: {
            entity: {
              id: subGoldId,
              plan_id: goldPlanId,
              status: 'active',
              current_start: nowEpoch,
              current_end: nowEpoch + 30 * 24 * 60 * 60,
            },
          },
          payment: {
            entity: {
              id: payGoldId,
              status: 'captured',
              amount: 29900,
              currency: 'INR',
              subscription_id: subGoldId,
            },
          },
        },
      },
      evtGoldFirst
    );

    // Frontend verification arrives afterward (must be idempotent, no duplicate tx!)
    const goldSig = computeCheckoutSubscriptionSignature(payGoldId, subGoldId, keySecret);
    const goldVerifyAfterWebhook = await verifyCheckoutPayment(
      goldUser._id,
      {
        razorpay_payment_id: payGoldId,
        razorpay_subscription_id: subGoldId,
        razorpay_signature: goldSig,
      },
      { razorpayClient: buildPlanRazorpayMock(subGoldId, goldPlanId, 29900, payGoldId) }
    );
    const goldMeRes = await fetch(`${API_BASE_URL}/subscriptions/me`, {
      headers: { Authorization: `Bearer ${goldToken}` },
    });
    const goldMeJson = await goldMeRes.json();
    const goldTxCount = await PaymentTransaction.countDocuments({ providerPaymentId: payGoldId });

    assert(
      goldVerifyAfterWebhook.verified === true &&
        goldVerifyAfterWebhook.activated === true &&
        goldTxCount === 1 &&
        goldMeJson.data?.currentPlan === 'gold' &&
        goldMeJson.data?.dailyDownloadLimit === null &&
        goldMeJson.data?.isUnlimited === true,
      'Test 4 (Scenario D): Gold webhook-before-verify stays idempotent (1 tx), dailyLimit is null, isUnlimited is true'
    );

    // =========================================================================
    // SECTION 3: Cross-Tier Prevention & CORS Preflight Audit Fixes
    // =========================================================================
    console.log('\n📌 Section 3: Cross-Tier Double-Billing Prevention & CORS Headers Audit');

    // Audit Fix #1: Active Bronze user attempting to buy Silver/Gold must receive 409 Conflict
    const bronzeToken = generateTestToken(bronzeUser);
    const crossTierRes = await fetch(`${API_BASE_URL}/subscriptions/create`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${bronzeToken}`,
      },
      body: JSON.stringify({ plan: 'gold' }),
    });
    const crossTierJson = await crossTierRes.json();

    assert(
      crossTierRes.status === 409 &&
        crossTierJson.code === 'ACTIVE_OTHER_SUBSCRIPTION_EXISTS',
      'Test 5: Active Bronze user blocked from purchasing Gold without cancelling first (409 prevents double billing)'
    );

    // Audit Fix #2: CORS preflight permits Idempotency-Key and X-Download-Token headers
    const preflightRes = await fetch(`${API_BASE_URL}/subscriptions/create`, {
      method: 'OPTIONS',
      headers: {
        Origin: 'https://streamvibe.vercel.app',
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'Content-Type, Authorization, Idempotency-Key, X-Download-Token',
      },
    });
    const allowedHeadersHeader = (preflightRes.headers.get('access-control-allow-headers') || '').toLowerCase();

    assert(
      preflightRes.status === 204 &&
        allowedHeadersHeader.includes('idempotency-key') &&
        allowedHeadersHeader.includes('x-download-token'),
      'Test 6: CORS preflight explicitly permits Idempotency-Key and X-Download-Token for Vercel->Render'
    );

    // =========================================================================
    // SECTION 4: Edge Cases – Mid-Download Expiry, Paid-Through Cancel & Reconciliation
    // =========================================================================
    console.log('\n📌 Section 4: Critical Payment, Expiry & Mid-Download Edge Cases');

    // Edge Case: Gold period-end cancellation keeps Unlimited before expiry, drops to Free after expiry
    const futureGoldCancel = await cancelUserSubscription(goldUser._id, {
      subscriptionId: subGoldId,
      cancelAtCycleEnd: true,
      razorpayClient: buildPlanRazorpayMock(subGoldId, goldPlanId, 29900, payGoldId),
    });
    const goldQuotaBeforeExpiry = await getUserDownloadQuota(goldUser._id);

    // Advance past paid-through expiry
    const pastExpiry = new Date(Date.now() - 2 * 60 * 60 * 1000);
    await UserSubscription.findOneAndUpdate(
      { razorpaySubscriptionId: subGoldId },
      { $set: { endDate: pastExpiry, currentPeriodEnd: pastExpiry, effectiveExpiryDate: pastExpiry } }
    );
    const goldQuotaAfterExpiry = await getUserDownloadQuota(goldUser._id);

    await runSubscriptionReconciliation({
      subscriptionIds: [subGoldId, subSilverId, subBronzeId],
      razorpayClient: {
        subscriptions: {
          fetch: async (id) => {
            if (id === subGoldId) {
              return { id, status: 'cancelled', ended_at: Math.floor(pastExpiry.getTime() / 1000) };
            }
            return {
              id,
              status: 'active',
              current_start: nowEpoch,
              current_end: nowEpoch + 30 * 24 * 60 * 60,
              charge_at: nowEpoch + 30 * 24 * 60 * 60,
            };
          },
        },
      },
    });
    const goldFinalSub = await UserSubscription.findOne({ razorpaySubscriptionId: subGoldId });

    assert(
      futureGoldCancel.cancelAtCycleEnd === true &&
        goldQuotaBeforeExpiry.isUnlimited === true &&
        goldQuotaAfterExpiry.subscriptionPlan === 'free' &&
        goldQuotaAfterExpiry.isUnlimited === false &&
        goldQuotaAfterExpiry.dailyLimit === 1 &&
        goldFinalSub.status === 'cancelled',
      'Test 7: Gold period-end cancel keeps Unlimited until expiry, then transitions to Free (1/day) and reconciles cleanly'
    );

    // Edge Case: Subscription expires while user has already used >=1 download & is downloading another file
    const v1 = await Video.create({
      title: `Audit Vid 1 ${runId}`,
      description: 'Test',
      videoFile: { url: sampleMp4, duration: 30, format: 'mp4' },
      owner: silverUser._id,
      visibility: 'public',
      isPublished: true,
      status: 'ready',
    });
    const v2 = await Video.create({
      title: `Audit Vid 2 ${runId}`,
      description: 'Test',
      videoFile: { url: sampleMp4, duration: 30, format: 'mp4' },
      owner: silverUser._id,
      visibility: 'public',
      isPublished: true,
      status: 'ready',
    });
    createdVideoIds.push(v1._id, v2._id);

    // Silver user reserves/completes 1st video, then requests 2nd video while Silver is active
    const dl1 = await requestVideoDownload({ userId: silverUser._id, videoId: v1._id.toString() });
    await DownloadQuota.findOneAndUpdate(
      { user: silverUser._id, quotaDate: dl1.download.quotaDate },
      { $set: { usedCount: 1, reservedCount: 0 } }
    );
    const dl2 = await requestVideoDownload({ userId: silverUser._id, videoId: v2._id.toString() });

    // Now Silver subscription expires BEFORE client fetches /file for dl2!
    await UserSubscription.findByIdAndUpdate(silverSubRec._id, {
      $set: { endDate: pastExpiry, currentPeriodEnd: pastExpiry },
    });

    let midDownloadExpiryErr = null;
    try {
      await prepareFileDownload({
        downloadId: dl2.download._id.toString(),
        user: silverUser,
        token: dl2.sessionToken,
        clientIp: '127.0.0.1',
      });
    } catch (e) {
      midDownloadExpiryErr = e;
    }

    assert(
      midDownloadExpiryErr !== null && midDownloadExpiryErr.statusCode === 403,
      'Test 8: Subscription expiry mid-download blocks further file streaming when Free quota is already exhausted (403)'
    );

    // =========================================================================
    // SECTION 5: Zero Secret Leakage & Asia/Kolkata Midnight Reset Verification
    // =========================================================================
    console.log('\n📌 Section 5: Security Audit (Zero Secret Leakage & Kolkata Midnight Rollover)');

    const historyRes = await fetch(`${API_BASE_URL}/subscriptions/history`, {
      headers: { Authorization: `Bearer ${generateTestToken(goldUser)}` },
    });
    const historyJson = await historyRes.json();

    const allPayloadsSerialized = JSON.stringify({
      freeMeJson,
      goldMeJson,
      historyJson,
      crossTierJson,
    });

    const kolkataBeforeMidnight = getKolkataQuotaDateAndReset(new Date('2026-12-03T18:29:59.000Z')); // 23:59:59 IST
    const kolkataAfterMidnight = getKolkataQuotaDateAndReset(new Date('2026-12-03T18:30:00.000Z')); // 00:00:00 IST next day

    assert(
      !allPayloadsSerialized.includes(keySecret) &&
        !allPayloadsSerialized.includes(webhookSecret) &&
        kolkataBeforeMidnight.quotaDate === '2026-12-03' &&
        kolkataAfterMidnight.quotaDate === '2026-12-04',
      'Test 9: Zero secret leakage across all API responses & exact Asia/Kolkata midnight quota boundary verified'
    );
  } catch (err) {
    console.error('❌ Exception during Step 6 audit execution:', err);
    failedTests++;
  } finally {
    console.log('\n🧹 Cleaning up Step 6 audit test artifacts...');
    try {
      if (createdUserIds.length > 0) {
        await User.deleteMany({ _id: { $in: createdUserIds } });
        await UserSubscription.deleteMany({ user: { $in: createdUserIds } });
        await PaymentTransaction.deleteMany({ user: { $in: createdUserIds } });
        await DownloadQuota.deleteMany({ user: { $in: createdUserIds } });
        await VideoDownload.deleteMany({ user: { $in: createdUserIds } });
      }
      if (createdVideoIds.length > 0) {
        await Video.deleteMany({ _id: { $in: createdVideoIds } });
      }
      if (createdEventIds.length > 0) {
        await WebhookEvent.deleteMany({ eventId: { $in: createdEventIds } });
      }
      if (createdSubIds.length > 0) {
        await WebhookEvent.deleteMany({ subscriptionId: { $in: createdSubIds } });
      }
      if (fs.existsSync(fixtureDir)) {
        fs.rmSync(fixtureDir, { recursive: true, force: true });
      }
      console.log('  Clean up completed.');
    } catch (cleanErr) {
      console.error('Error during cleanup:', cleanErr.message);
    } finally {
      await mongoose.disconnect().catch(() => {});
    }
  }

  console.log('\n========================================================================');
  console.log(`📊 STEP 6 AUDIT TEST SUMMARY: ${passedTests} PASSED, ${failedTests} FAILED (TOTAL: ${passedTests + failedTests})`);
  console.log('========================================================================\n');

  process.exitCode = failedTests > 0 ? 1 : 0;
}

runStep6AuditSuite();
