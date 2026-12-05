/**
 * STREAMVIBE: PHASE 6 STEP 8 – RAZORPAY TEST MODE END-TO-END ACCEPTANCE SUITE
 *
 * Strictly separates results into:
 *   - GATEWAY_PASS / GATEWAY_FAIL : Real HTTP / API calls to live api.razorpay.com in TEST MODE
 *   - SIMULATED                   : Controlled / mocked Razorpay callbacks & lifecycle events against real Express + MongoDB
 *
 * Strictly runs in RAZORPAY_MODE=test. NEVER uses Live credentials or real money.
 */

import dns from 'dns';
import path from 'path';
import crypto from 'crypto';
import { fileURLToPath } from 'url';
import mongoose from 'mongoose';
import dotenv from 'dotenv';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
dotenv.config({ path: path.join(__dirname, '.env') });

dns.setServers(['8.8.8.8', '1.1.1.1']);

import { connectDB } from './src/config/db.js';
import { getRazorpayInstance, getPublicRazorpayConfig } from './src/config/razorpay.config.js';
import { SUBSCRIPTION_PLANS } from './src/config/subscriptionPlans.config.js';
import User from './src/models/User.model.js';
import RazorpayPlanMapping from './src/models/RazorpayPlanMapping.model.js';
import UserSubscription from './src/models/UserSubscription.model.js';
import PaymentTransaction from './src/models/PaymentTransaction.model.js';
import DownloadQuota from './src/models/DownloadQuota.model.js';
import VideoDownload from './src/models/VideoDownload.model.js';
import Video from './src/models/Video.model.js';
import WebhookEvent from './src/models/WebhookEvent.model.js';
import DistributedLock from './src/models/DistributedLock.model.js';
import { generateAccessToken } from './src/utils/jwt.js';
import {
  acquireDistributedLock,
  releaseDistributedLock,
} from './src/services/distributedLock.service.js';
import {
  getUserDownloadQuota,
  getKolkataQuotaDateAndReset,
  atomicReserveQuota,
  atomicRecordDownloadCompletion,
} from './src/services/downloadEntitlement.service.js';
import { createRazorpaySubscription, cancelUserSubscription } from './src/services/razorpaySubscription.service.js';
import { computeCheckoutSubscriptionSignature, verifyCheckoutPayment } from './src/services/razorpayVerification.service.js';
import {
  computeWebhookHmacSignature,
  processRazorpayWebhook,
  recoverRetryableWebhookEvents,
} from './src/services/razorpayWebhook.service.js';

const API_BASE_URL = process.env.API_BASE_URL || 'http://localhost:5000/api/v1';

const summary = {
  gatewayPassed: 0,
  gatewayFailed: 0,
  simulatedPassed: 0,
  simulatedFailed: 0,
};

function assertGateway(condition, label, details = '') {
  if (condition) {
    console.log(`  ✅ [GATEWAY_PASS] ${label}${details ? ' — ' + details : ''}`);
    summary.gatewayPassed++;
  } else {
    console.error(`  ❌ [GATEWAY_FAIL] ${label}${details ? ' — ' + details : ''}`);
    summary.gatewayFailed++;
  }
}

function assertSimulated(condition, label, details = '') {
  if (condition) {
    console.log(`  🧪 [SIMULATED_PASS] ${label}${details ? ' — ' + details : ''}`);
    summary.simulatedPassed++;
  } else {
    console.error(`  ❌ [SIMULATED_FAIL] ${label}${details ? ' — ' + details : ''}`);
    summary.simulatedFailed++;
  }
}

function makeToken(user) {
  return generateAccessToken({
    _id: user._id.toString(),
    role: user.role || 'user',
    username: user.username,
  });
}

async function apiReq(endpoint, method = 'GET', token = null, body = null) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${API_BASE_URL}${endpoint}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = { raw: text };
  }
  return { status: res.status, data: json, rawText: text };
}

function signWebhook(payloadObj, eventId) {
  const rawBody = Buffer.from(JSON.stringify(payloadObj), 'utf8');
  const sig = computeWebhookHmacSignature(rawBody, process.env.RAZORPAY_WEBHOOK_SECRET);
  return {
    rawBody,
    headers: {
      'x-razorpay-signature': sig,
      'x-razorpay-event-id': eventId,
    },
  };
}

async function runStep8AcceptanceSuite() {
  console.log('\n================================================================================');
  console.log('🚀 STREAMVIBE: PHASE 6 STEP 8 – RAZORPAY TEST MODE ACCEPTANCE TEST SUITE');
  console.log('================================================================================\n');

  await connectDB();

  const runId = `s8_${Date.now().toString(36)}_${crypto.randomBytes(2).toString('hex')}`;
  const keySecret = process.env.RAZORPAY_KEY_SECRET;
  const rzp = getRazorpayInstance();

  const createdUserIds = [];
  const createdSubIdsToClean = [];
  const createdVideoIds = [];
  const createdEventIds = [];
  const createdLockNames = [];

  try {
    const [userBronze, userSilver, userGold, userMixed, adminUser] = await Promise.all([
      User.create({
        username: `s8b_${runId}`,
        displayName: `Step8 Bronze ${runId}`,
        email: `s8b_${runId}@streamvibe.test`,
        password: 'TestPassword123!',
        role: 'user',
      }),
      User.create({
        username: `s8s_${runId}`,
        displayName: `Step8 Silver ${runId}`,
        email: `s8s_${runId}@streamvibe.test`,
        password: 'TestPassword123!',
        role: 'user',
      }),
      User.create({
        username: `s8g_${runId}`,
        displayName: `Step8 Gold ${runId}`,
        email: `s8g_${runId}@streamvibe.test`,
        password: 'TestPassword123!',
        role: 'user',
      }),
      User.create({
        username: `s8m_${runId}`,
        displayName: `Step8 Mixed ${runId}`,
        email: `s8m_${runId}@streamvibe.test`,
        password: 'TestPassword123!',
        role: 'user',
      }),
      User.create({
        username: `s8a_${runId}`,
        displayName: `Step8 Admin ${runId}`,
        email: `s8a_${runId}@streamvibe.test`,
        password: 'AdminPassword123!',
        role: 'admin',
      }),
    ]);

    createdUserIds.push(userBronze._id, userSilver._id, userGold._id, userMixed._id, adminUser._id);
    const tokenBronze = makeToken(userBronze);
    const tokenSilver = makeToken(userSilver);
    const tokenGold = makeToken(userGold);
    const tokenMixed = makeToken(userMixed);
    const tokenAdmin = makeToken(adminUser);

    // =========================================================================
    // PART A: ACTUAL RAZORPAY TEST MODE API ACCEPTANCE TESTS
    // =========================================================================
    console.log('--- Part A: Actual Razorpay Test Mode Gateway Tests ---');

    // 1. Test Mode Environment Validation
    const pubCfg = getPublicRazorpayConfig();
    assertGateway(
      process.env.RAZORPAY_MODE === 'test' &&
        pubCfg.mode === 'test' &&
        String(pubCfg.keyId).startsWith('rzp_test_') &&
        Boolean(process.env.RAZORPAY_KEY_SECRET) &&
        Boolean(process.env.RAZORPAY_WEBHOOK_SECRET),
      'Test 1: Environment strictly configured in Razorpay TEST MODE with valid Test Key & Webhook Secret prefix'
    );

    // 2. Razorpay Plan Mapping Verification against Live Razorpay API
    const expectedSpecs = {
      bronze: { planId: 'plan_U6Ebir7EHZC51d', amount: 9900 },
      silver: { planId: 'plan_U6EcbA6JblCLes', amount: 19900 },
      gold: { planId: 'plan_U6EcrilFc0NDZ8', amount: 29900 },
    };
    const dbMappings = await RazorpayPlanMapping.find({ mode: 'test', isVerified: true }).lean();
    let allPlansVerified = dbMappings.length === 3;
    for (const tier of ['bronze', 'silver', 'gold']) {
      const m = dbMappings.find((doc) => doc.plan === tier);
      if (!m || m.razorpayPlanId !== expectedSpecs[tier].planId) {
        allPlansVerified = false;
        break;
      }
      const remotePlan = await rzp.plans.fetch(m.razorpayPlanId);
      const matches =
        remotePlan &&
        remotePlan.id === expectedSpecs[tier].planId &&
        remotePlan.period === 'monthly' &&
        remotePlan.interval === 1 &&
        remotePlan.item?.currency === 'INR' &&
        Number(remotePlan.item?.amount) === expectedSpecs[tier].amount;
      if (!matches) {
        allPlansVerified = false;
      }
    }
    assertGateway(
      allPlansVerified &&
        SUBSCRIPTION_PLANS.free.dailyLimit === 1 &&
        SUBSCRIPTION_PLANS.bronze.dailyLimit === 10 &&
        SUBSCRIPTION_PLANS.silver.dailyLimit === 50 &&
        SUBSCRIPTION_PLANS.gold.dailyLimit === null,
      'Test 2: All 3 Razorpay Test Mode Plans fetched from api.razorpay.com & matched MongoDB mappings cleanly'
    );

    // 3. Backend Subscription Creation against Live Razorpay API + Pending Isolation
    const freeRes = await apiReq('/subscriptions/create', 'POST', tokenBronze, { plan: 'free' });
    const createBronze = await apiReq('/subscriptions/create', 'POST', tokenBronze, {
      plan: 'bronze',
      price: 1, // tamper attempt must be ignored
    });
    const createSilver = await apiReq('/subscriptions/create', 'POST', tokenSilver, {
      plan: 'silver',
    });
    const createGold = await apiReq('/subscriptions/create', 'POST', tokenGold, {
      plan: 'gold',
    });

    const realBronzeSubId = createBronze.data?.data?.subscriptionId;
    const realSilverSubId = createSilver.data?.data?.subscriptionId;
    const realGoldSubId = createGold.data?.data?.subscriptionId;
    [realBronzeSubId, realSilverSubId, realGoldSubId].forEach((id) => {
      if (id) createdSubIdsToClean.push(id);
    });

    let remoteBronzeFetched = null;
    if (realBronzeSubId) {
      remoteBronzeFetched = await rzp.subscriptions.fetch(realBronzeSubId);
    }
    const quotaBeforePay = await getUserDownloadQuota(userBronze._id);

    assertGateway(
      freeRes.status === 400 &&
        createBronze.status === 201 &&
        createSilver.status === 201 &&
        createGold.status === 201 &&
        String(realBronzeSubId).startsWith('sub_') &&
        String(realSilverSubId).startsWith('sub_') &&
        String(realGoldSubId).startsWith('sub_') &&
        remoteBronzeFetched?.id === realBronzeSubId &&
        remoteBronzeFetched?.plan_id === expectedSpecs.bronze.planId &&
        remoteBronzeFetched?.status === 'created' &&
        quotaBeforePay.subscriptionPlan === 'free' &&
        quotaBeforePay.dailyLimit === 1,
      'Test 3: Live Razorpay Test Mode Subscriptions created for Bronze/Silver/Gold, Free blocked (400), quota stays Free (1/day) prior to payment',
      `statuses=${createBronze.status}/${createSilver.status}/${createGold.status}, subIds=${realBronzeSubId}, ${realSilverSubId}, ${realGoldSubId}`
    );

    if (!realBronzeSubId || !realSilverSubId || !realGoldSubId) {
      throw new Error(
        `Missing live Test Mode subscriptionId(s): bronze=${createBronze.status} (${createBronze.data?.message}), silver=${createSilver.status} (${createSilver.data?.message}), gold=${createGold.status} (${createGold.data?.message})`
      );
    }

    // 4. Duplicate Subscription Creation Prevention + Checkout Payload Validation (5)
    const dupBronze = await apiReq('/subscriptions/create', 'POST', tokenBronze, {
      plan: 'bronze',
    });
    const hasSecretLeak =
      createBronze.rawText.includes(keySecret) ||
      createBronze.rawText.includes(process.env.RAZORPAY_WEBHOOK_SECRET);
    assertGateway(
      dupBronze.status === 200 &&
        dupBronze.data?.data?.subscriptionId === realBronzeSubId &&
        dupBronze.data?.data?.isExisting === true &&
        createBronze.data?.data?.keyId === pubCfg.keyId &&
        createBronze.data?.data?.amount === 9900 &&
        !hasSecretLeak,
      'Test 4 & 5: Duplicate create reuses existing live sub_*, Checkout payload has valid keyId/amount & zero secret leakage'
    );

    // =========================================================================
    // PART B: SIMULATED / CONTROLLED GATEWAY ACCEPTANCE TESTS (Real Express/DB)
    // =========================================================================
    console.log('\n--- Part B: Simulated Lifecycle, Webhook & Concurrency Acceptance Tests ---');

    const nowUnix = Math.floor(Date.now() / 1000);

    // 6 & 12. Valid Signature Verification -> Bronze Entitlement (10/day)
    const payBronzeId = `pay_s8_bronze_${runId}`;
    const sigBronze = computeCheckoutSubscriptionSignature(payBronzeId, realBronzeSubId, keySecret);
    const bronzeVerifyRes = await verifyCheckoutPayment(
      userBronze._id,
      {
        razorpay_subscription_id: realBronzeSubId,
        razorpay_payment_id: payBronzeId,
        razorpay_signature: sigBronze,
      },
      {
        razorpayClient: {
          payments: {
            fetch: async () => ({ id: payBronzeId, status: 'captured', amount: 9900, currency: 'INR', method: 'card' }),
          },
          subscriptions: {
            fetch: async () => ({
              id: realBronzeSubId,
              plan_id: expectedSpecs.bronze.planId,
              status: 'active',
              current_start: nowUnix,
              current_end: nowUnix + 30 * 86400,
            }),
          },
        },
      }
    );
    const bronzeQuota = await getUserDownloadQuota(userBronze._id);
    assertSimulated(
      bronzeVerifyRes.verified === true &&
        bronzeQuota.subscriptionPlan === 'bronze' &&
        bronzeQuota.dailyLimit === 10 &&
        bronzeQuota.isUnlimited === false,
      'Test 6 & 12: Signature verification activates Bronze entitlement (10 downloads/day)'
    );

    // Double-billing guard while active Bronze
    const doubleBillRes = await apiReq('/subscriptions/create', 'POST', tokenBronze, { plan: 'gold' });
    assertSimulated(
      doubleBillRes.status === 409,
      'Test 4b: Active Bronze subscriber blocked from duplicate Gold subscription (409 Conflict)'
    );

    // 7. Invalid Signature Rejection
    const badVerifyHttp = await apiReq('/subscriptions/verify-payment', 'POST', tokenSilver, {
      razorpay_subscription_id: realSilverSubId,
      razorpay_payment_id: `pay_bad_${runId}`,
      razorpay_signature: 'invalid_tampered_signature',
    });
    const silverQuotaStillFree = await getUserDownloadQuota(userSilver._id);
    assertSimulated(
      badVerifyHttp.status === 400 && silverQuotaStillFree.subscriptionPlan === 'free',
      'Test 7: Invalid checkout signature rejected (HTTP 400) without granting Silver quota'
    );

    // 8 & 9. Webhook Signature Validation & Duplicate Webhook Idempotency
    const badWhRes = await fetch(`${API_BASE_URL}/webhooks/razorpay`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Razorpay-Signature': '0000invalid',
        'x-razorpay-event-id': `evt_bad_${runId}`,
      },
      body: JSON.stringify({ event: 'subscription.activated', payload: {} }),
    });

    // 10 & 14. Webhook-Before-Verification Ordering -> Gold Entitlement (null / isUnlimited: true)
    const goldPayId = `pay_s8_gold_${runId}`;
    const evtGoldId = `evt_gold_act_${runId}`;
    createdEventIds.push(evtGoldId);
    const goldWh = signWebhook(
      {
        event: 'subscription.activated',
        created_at: nowUnix,
        payload: {
          subscription: {
            entity: {
              id: realGoldSubId,
              plan_id: expectedSpecs.gold.planId,
              status: 'active',
              current_start: nowUnix,
              current_end: nowUnix + 30 * 86400,
              charge_at: nowUnix + 30 * 86400,
            },
          },
          payment: {
            entity: {
              id: goldPayId,
              amount: 29900,
              currency: 'INR',
              status: 'captured',
              method: 'upi',
            },
          },
        },
      },
      evtGoldId
    );
    const [wh1, wh2] = await Promise.all([
      processRazorpayWebhook(goldWh.rawBody, goldWh.headers),
      processRazorpayWebhook(goldWh.rawBody, goldWh.headers),
    ]);
    const sigGold = computeCheckoutSubscriptionSignature(goldPayId, realGoldSubId, keySecret);
    await verifyCheckoutPayment(
      userGold._id,
      {
        razorpay_subscription_id: realGoldSubId,
        razorpay_payment_id: goldPayId,
        razorpay_signature: sigGold,
      },
      {
        razorpayClient: {
          payments: {
            fetch: async () => ({ id: goldPayId, status: 'captured', amount: 29900, currency: 'INR', method: 'upi' }),
          },
          subscriptions: {
            fetch: async () => ({
              id: realGoldSubId,
              plan_id: expectedSpecs.gold.planId,
              status: 'active',
              current_start: nowUnix,
              current_end: nowUnix + 30 * 86400,
            }),
          },
        },
      }
    );
    const goldTxCount = await PaymentTransaction.countDocuments({ providerPaymentId: goldPayId });
    const goldQuota = await getUserDownloadQuota(userGold._id);
    assertSimulated(
      badWhRes.status === 401 &&
        (wh1.processingStatus === 'processed' || wh2.processingStatus === 'processed') &&
        goldTxCount === 1 &&
        goldQuota.subscriptionPlan === 'gold' &&
        goldQuota.dailyLimit === null &&
        goldQuota.isUnlimited === true,
      'Test 8, 9, 10 & 14: Webhook rejects tampered sig (401), dedupes duplicates, and Gold webhook-before-verify yields Unlimited quota'
    );

    // 11 & 13. Verification-Before-Webhook Ordering -> Silver Entitlement (50/day)
    const silverPayId = `pay_s8_silver_${runId}`;
    const sigSilver = computeCheckoutSubscriptionSignature(silverPayId, realSilverSubId, keySecret);
    await verifyCheckoutPayment(
      userSilver._id,
      {
        razorpay_subscription_id: realSilverSubId,
        razorpay_payment_id: silverPayId,
        razorpay_signature: sigSilver,
      },
      {
        razorpayClient: {
          payments: {
            fetch: async () => ({ id: silverPayId, status: 'captured', amount: 19900, currency: 'INR', method: 'netbanking' }),
          },
          subscriptions: {
            fetch: async () => ({
              id: realSilverSubId,
              plan_id: expectedSpecs.silver.planId,
              status: 'active',
              current_start: nowUnix,
              current_end: nowUnix + 30 * 86400,
            }),
          },
        },
      }
    );
    const evtSilverId = `evt_silver_act_${runId}`;
    createdEventIds.push(evtSilverId);
    const silverWh = signWebhook(
      {
        event: 'subscription.activated',
        created_at: nowUnix + 5,
        payload: {
          subscription: {
            entity: {
              id: realSilverSubId,
              plan_id: expectedSpecs.silver.planId,
              status: 'active',
              current_start: nowUnix,
              current_end: nowUnix + 30 * 86400,
            },
          },
          payment: { entity: { id: silverPayId, amount: 19900, currency: 'INR', status: 'captured' } },
        },
      },
      evtSilverId
    );
    await processRazorpayWebhook(silverWh.rawBody, silverWh.headers);
    const silverQuota = await getUserDownloadQuota(userSilver._id);
    const silverTxCount = await PaymentTransaction.countDocuments({ providerPaymentId: silverPayId });
    assertSimulated(
      silverQuota.subscriptionPlan === 'silver' &&
        silverQuota.dailyLimit === 50 &&
        silverTxCount === 1,
      'Test 11 & 13: Silver verification-before-webhook activates 50 downloads/day with single tx'
    );

    // 15 & 16. Failed Payment Handling + Successful Renewal Handling
    const evtFailRenId = `evt_failren_${runId}`;
    const evtSuccRenId = `evt_succren_${runId}`;
    createdEventIds.push(evtFailRenId, evtSuccRenId);
    const subSilverBefore = await UserSubscription.findOne({ razorpaySubscriptionId: realSilverSubId });
    const prevEndMs = subSilverBefore.endDate.getTime();

    const failRenWh = signWebhook(
      {
        event: 'subscription.pending',
        created_at: nowUnix + 50,
        payload: {
          subscription: { entity: { id: realSilverSubId, plan_id: expectedSpecs.silver.planId, status: 'pending' } },
          payment: {
            entity: {
              id: `pay_ren_fail_${runId}`,
              amount: 19900,
              currency: 'INR',
              status: 'failed',
              error_description: 'Simulated insufficient funds',
            },
          },
        },
      },
      evtFailRenId
    );
    await processRazorpayWebhook(failRenWh.rawBody, failRenWh.headers);
    const subDuringFail = await UserSubscription.findOne({ razorpaySubscriptionId: realSilverSubId });
    const quotaDuringFail = await getUserDownloadQuota(userSilver._id);

    const succRenWh = signWebhook(
      {
        event: 'subscription.charged',
        created_at: nowUnix + 100,
        payload: {
          subscription: {
            entity: {
              id: realSilverSubId,
              plan_id: expectedSpecs.silver.planId,
              status: 'active',
              current_start: nowUnix + 100,
              current_end: nowUnix + 60 * 86400,
            },
          },
          payment: {
            entity: { id: `pay_ren_ok_${runId}`, amount: 19900, currency: 'INR', status: 'captured' },
          },
        },
      },
      evtSuccRenId
    );
    await processRazorpayWebhook(succRenWh.rawBody, succRenWh.headers);
    const subAfterRenewal = await UserSubscription.findOne({ razorpaySubscriptionId: realSilverSubId });
    const quotaAfterRenewal = await getUserDownloadQuota(userSilver._id);

    assertSimulated(
      subDuringFail.status === 'pending' &&
        subDuringFail.endDate.getTime() === prevEndMs &&
        quotaDuringFail.subscriptionPlan === 'free' &&
        subAfterRenewal.status === 'active' &&
        subAfterRenewal.successfulRenewalCount >= 1 &&
        subAfterRenewal.endDate.getTime() > prevEndMs &&
        quotaAfterRenewal.subscriptionPlan === 'silver',
      'Test 15 & 16: Failed renewal suspends Silver without extending cycle; recovery charge extends cycle & restores 50/day'
    );

    // 17 & 18. Cancellation + Expiry -> Free Downgrade
    await cancelUserSubscription(userGold._id, {
      cancelAtCycleEnd: true,
      razorpayClient: { subscriptions: { cancel: async () => ({ id: realGoldSubId, status: 'active' }) } },
    });
    const goldQuotaWhilePendingCancel = await getUserDownloadQuota(userGold._id);
    const evtGoldCompId = `evt_gold_comp_${runId}`;
    createdEventIds.push(evtGoldCompId);
    const goldCompWh = signWebhook(
      {
        event: 'subscription.completed',
        created_at: nowUnix + 200,
        payload: {
          subscription: { entity: { id: realGoldSubId, plan_id: expectedSpecs.gold.planId, status: 'completed' } },
        },
      },
      evtGoldCompId
    );
    await processRazorpayWebhook(goldCompWh.rawBody, goldCompWh.headers);
    const goldQuotaAfterExpiry = await getUserDownloadQuota(userGold._id);
    assertSimulated(
      goldQuotaWhilePendingCancel.subscriptionPlan === 'gold' &&
        goldQuotaAfterExpiry.subscriptionPlan === 'free' &&
        goldQuotaAfterExpiry.dailyLimit === 1,
      'Test 17 & 18: Cancel-at-cycle-end preserves Gold until expiry/completed webhook downgrades cleanly to Free (1/day)'
    );

    // 19. Distributed Lock Enforcement
    const s8LockName = `lock_s8_${runId}`;
    createdLockNames.push(s8LockName);
    const l1 = await acquireDistributedLock(s8LockName, { ownerToken: 'node_1', leaseMs: 5000 });
    const l2 = await acquireDistributedLock(s8LockName, { ownerToken: 'node_2', leaseMs: 5000 });
    await releaseDistributedLock(l1);
    assertSimulated(
      l1.acquired === true && l2.acquired === false && l2.reason === 'LOCK_HELD_BY_OTHER_OWNER',
      'Test 19: Distributed lock blocks overlapping worker execution atomically'
    );

    // 20. Webhook Retry Recovery
    const evtRetryS8Id = `evt_retry_s8_${runId}`;
    createdEventIds.push(evtRetryS8Id);
    const retryWh = signWebhook(
      {
        event: 'subscription.charged',
        created_at: nowUnix + 250,
        payload: {
          subscription: {
            entity: {
              id: realBronzeSubId,
              plan_id: expectedSpecs.bronze.planId,
              status: 'active',
              current_start: nowUnix + 250,
              current_end: nowUnix + 60 * 86400,
            },
          },
          payment: {
            entity: { id: `pay_s8_retry_${runId}`, amount: 9900, currency: 'INR', status: 'captured' },
          },
        },
      },
      evtRetryS8Id
    );
    try {
      await processRazorpayWebhook(retryWh.rawBody, retryWh.headers, {
        _beforeTransaction: async () => {
          const e = new Error('Simulated DB transient outage');
          e.isTransient = true;
          throw e;
        },
      });
    } catch {}
    await WebhookEvent.updateOne(
      { eventId: evtRetryS8Id },
      { $set: { nextRetryAt: new Date(Date.now() - 1000) } }
    );
    const recSummary = await recoverRetryableWebhookEvents({ batchSize: 10 });
    const recDoc = await WebhookEvent.findOne({ eventId: evtRetryS8Id });
    assertSimulated(
      recSummary.recovered >= 1 && recDoc?.processingStatus === 'processed',
      'Test 20: Retryable webhook event recovered cleanly by automated recovery worker'
    );

    // 21. Cross-User IDOR & Admin RBAC Rejection
    const idorAttempt = await apiReq('/subscriptions/verify-payment', 'POST', tokenMixed, {
      razorpay_subscription_id: realBronzeSubId,
      razorpay_payment_id: `pay_idor_${runId}`,
      razorpay_signature: computeCheckoutSubscriptionSignature(`pay_idor_${runId}`, realBronzeSubId, keySecret),
    });
    const nonAdminRec = await apiReq('/admin/subscriptions/reconcile', 'POST', tokenMixed, {});
    const adminRecWh = await apiReq('/admin/webhooks/recover', 'POST', tokenAdmin, { batchSize: 5 });
    assertSimulated(
      idorAttempt.status === 403 && nonAdminRec.status === 403 && adminRecWh.status === 200,
      'Test 21: Cross-user verify rejected (403), non-admin reconcile blocked (403), admin authorized (200)'
    );

    // 22. Quota History & usedCount Preservation across Upgrade/Downgrade
    const vid = await Video.create({
      title: `S8 Video ${runId}`,
      videoFile: {
        url: 'https://res.cloudinary.com/demo/video/upload/sample.mp4',
        duration: 60,
      },
      thumbnail: {
        url: 'https://res.cloudinary.com/demo/image/upload/sample.jpg',
      },
      owner: adminUser._id,
    });
    createdVideoIds.push(vid._id);

    await atomicReserveQuota(userMixed._id);
    await atomicRecordDownloadCompletion(userMixed._id);
    const { quotaDate } = getKolkataQuotaDateAndReset();
    await VideoDownload.create({
      user: userMixed._id,
      video: vid._id,
      status: 'completed',
      quality: '720p',
      subscriptionPlan: 'free',
      quotaDate,
    });

    const mixedSubId = `sub_s8_mixed_${runId}`;
    createdSubIdsToClean.push(mixedSubId);
    await UserSubscription.create({
      user: userMixed._id,
      plan: 'bronze',
      status: 'pending',
      subscriptionStatus: 'created',
      paymentProvider: 'razorpay',
      razorpayPlanId: expectedSpecs.bronze.planId,
      razorpaySubscriptionId: mixedSubId,
      billingInterval: 'monthly',
      billingAmount: 9900,
      currency: 'INR',
    });
    await verifyCheckoutPayment(
      userMixed._id,
      {
        razorpay_subscription_id: mixedSubId,
        razorpay_payment_id: `pay_mixed_${runId}`,
        razorpay_signature: computeCheckoutSubscriptionSignature(`pay_mixed_${runId}`, mixedSubId, keySecret),
      },
      {
        razorpayClient: {
          payments: {
            fetch: async () => ({ id: `pay_mixed_${runId}`, status: 'captured', amount: 9900, currency: 'INR' }),
          },
          subscriptions: {
            fetch: async () => ({
              id: mixedSubId,
              plan_id: expectedSpecs.bronze.planId,
              status: 'active',
              current_start: nowUnix,
              current_end: nowUnix + 30 * 86400,
            }),
          },
        },
      }
    );

    const quotaMixedUpgraded = await getUserDownloadQuota(userMixed._id);
    const dlHistoryCount = await VideoDownload.countDocuments({ user: userMixed._id, status: 'completed' });
    assertSimulated(
      quotaMixedUpgraded.subscriptionPlan === 'bronze' &&
        quotaMixedUpgraded.usedCount === 1 &&
        quotaMixedUpgraded.remainingCount === 9 &&
        dlHistoryCount === 1,
      'Test 22: Plan upgrade preserves today usedCount (1 -> remaining 9/10) and retains VideoDownload history'
    );

    console.log('\n--------------------------------------------------------------------------------');
    console.log(
      `📊 Step 8 Automated Summary: Gateway=${summary.gatewayPassed} passed / ${summary.gatewayFailed} failed | Simulated=${summary.simulatedPassed} passed / ${summary.simulatedFailed} failed`
    );
    console.log('--------------------------------------------------------------------------------\n');

    if (summary.gatewayFailed > 0 || summary.simulatedFailed > 0) {
      process.exitCode = 1;
    }
  } finally {
    await Promise.all([
      User.deleteMany({ _id: { $in: createdUserIds } }),
      UserSubscription.deleteMany({
        $or: [{ user: { $in: createdUserIds } }, { razorpaySubscriptionId: { $in: createdSubIdsToClean } }],
      }),
      PaymentTransaction.deleteMany({ user: { $in: createdUserIds } }),
      DownloadQuota.deleteMany({ user: { $in: createdUserIds } }),
      VideoDownload.deleteMany({ user: { $in: createdUserIds } }),
      Video.deleteMany({ _id: { $in: createdVideoIds } }),
      WebhookEvent.deleteMany({ eventId: { $in: createdEventIds } }),
      DistributedLock.deleteMany({ lockName: { $in: createdLockNames } }),
    ]).catch((err) => console.error('Cleanup error:', err.message));

    await mongoose.disconnect().catch(() => {});
  }
}

runStep8AcceptanceSuite().catch(async (err) => {
  console.error('❌ Fatal Step 8 error:', err);
  await mongoose.disconnect().catch(() => {});
  process.exitCode = 1;
});
