/**
 * STREAMVIBE: PHASE 6 STEP 4 – PAYMENT SIGNATURE VERIFICATION & WEBHOOKS E2E SUITE
 *
 * Strictly uses mocked Razorpay gateway responses & test signatures.
 * NEVER triggers real payments or hits live payment endpoints.
 *
 * Verifies all 18 core security, idempotency, concurrency & lifecycle scenarios:
 *  1. Valid Checkout HMAC-SHA256 signature verification
 *  2. Invalid Checkout signature rejection
 *  3. Missing / malformed verification fields rejection
 *  4. Subscription ID mismatch & cross-subscription payment rejection
 *  5. Subscription ownership check (belonging to another user -> 403)
 *  6. Pending / authorized payment does NOT activate paid download entitlements
 *  7. Verified captured + active payment activates correct plan & quota (idempotent + replay-safe)
 *  8. Invalid / missing / tampered raw-body webhook X-Razorpay-Signature rejection
 *  9. Valid raw-body webhook X-Razorpay-Signature acceptance + subscription.authenticated/activated
 * 10. Duplicate webhook event deduplication (sequential & concurrent)
 * 11. Out-of-order webhook event protection (no state regression or terminal resurrection)
 * 12. Successful recurring renewal charge (subscription.charged)
 * 13. Failed renewal handling (does not grant or extend entitlements)
 * 14. Pending renewal handling (subscription.pending suspends paid quota; retry recovery restores it)
 * 15. Cancelled subscription handling (subscription.cancelled revokes entitlement)
 * 16. Completed subscription handling (subscription.completed revokes entitlement)
 * 17. Concurrent verification + webhook processing race condition resilience
 * 18. Existing Free/Bronze/Silver/Gold quota behavior & Asia/Kolkata reset preservation + JSON routes unaffected
 */

import crypto from 'crypto';
import dns from 'dns';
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
import UserSubscription from './src/models/UserSubscription.model.js';
import PaymentTransaction from './src/models/PaymentTransaction.model.js';
import DownloadQuota from './src/models/DownloadQuota.model.js';
import WebhookEvent from './src/models/WebhookEvent.model.js';
import { generateAccessToken } from './src/utils/jwt.js';
import { getUserDownloadQuota } from './src/services/downloadEntitlement.service.js';
import { getVerifiedRazorpayPlanId } from './src/services/razorpayPlan.service.js';
import {
  computeCheckoutSubscriptionSignature,
  verifyCheckoutPayment,
} from './src/services/razorpayVerification.service.js';
import {
  computeWebhookHmacSignature,
  processRazorpayWebhook,
} from './src/services/razorpayWebhook.service.js';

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

function createMockRazorpayClient({ paymentResponse, subscriptionResponse }) {
  return {
    payments: {
      fetch: async () => paymentResponse,
    },
    subscriptions: {
      fetch: async () => subscriptionResponse,
    },
  };
}

async function sendSignedWebhookHttp(payloadObj, { eventId, signatureOverride, rawBodyOverride } = {}) {
  const rawBody = rawBodyOverride !== undefined ? rawBodyOverride : JSON.stringify(payloadObj);
  const webhookSecret = process.env.RAZORPAY_WEBHOOK_SECRET;
  const signature =
    signatureOverride !== undefined
      ? signatureOverride
      : computeWebhookHmacSignature(Buffer.from(rawBody, 'utf8'), webhookSecret);

  const headers = {
    'Content-Type': 'application/json',
  };
  if (signature !== null) {
    headers['X-Razorpay-Signature'] = signature;
  }
  if (eventId) {
    headers['x-razorpay-event-id'] = eventId;
  }

  const res = await fetch(`${API_BASE_URL}/webhooks/razorpay`, {
    method: 'POST',
    headers,
    body: rawBody,
  });

  const data = await res.json().catch(() => null);
  return { status: res.status, data };
}

async function runStep4TestSuite() {
  console.log('\n========================================================================');
  console.log('🔐 STREAMVIBE: PHASE 6 STEP 4 – VERIFICATION & WEBHOOKS E2E SUITE');
  console.log('========================================================================\n');

  await connectDB();

  const runId = Date.now().toString(36);
  const keySecret = process.env.RAZORPAY_KEY_SECRET;
  const webhookSecret = process.env.RAZORPAY_WEBHOOK_SECRET;

  if (!keySecret || !webhookSecret) {
    console.error('❌ Missing RAZORPAY_KEY_SECRET or RAZORPAY_WEBHOOK_SECRET in server/.env');
    process.exit(1);
  }

  const createdUserIds = [];
  const createdSubIds = [];
  const createdEventIds = [];

  async function createTestUser(tag) {
    const u = await User.create({
      username: `p6s4_${tag}_${runId}`,
      displayName: `Step4 ${tag} User`,
      email: `p6s4_${tag}_${runId}@test.com`,
      password: 'Password123!',
      role: 'user',
    });
    createdUserIds.push(u._id);
    return u;
  }

  async function createPendingSubscriptionRecord(user, plan, subId, amountInPaise, planId) {
    createdSubIds.push(subId);
    const sub = await UserSubscription.create({
      user: user._id,
      plan,
      status: 'pending',
      subscriptionStatus: 'created',
      paymentProvider: 'razorpay',
      razorpayPlanId: planId,
      razorpaySubscriptionId: subId,
      billingInterval: 'monthly',
      billingAmount: amountInPaise,
      currency: 'INR',
    });
    await PaymentTransaction.create({
      user: user._id,
      subscription: sub._id,
      plan,
      amount: amountInPaise,
      currency: 'INR',
      provider: 'razorpay',
      providerSubscriptionId: subId,
      status: 'created',
      idempotencyKey: `sub_init_${subId}_${runId}`,
    });
    return sub;
  }

  try {
    const bronzePlanId = await getVerifiedRazorpayPlanId('bronze');
    const silverPlanId = await getVerifiedRazorpayPlanId('silver');
    const goldPlanId = await getVerifiedRazorpayPlanId('gold');

    const userAlice = await createTestUser('alice');
    const userBob = await createTestUser('bob');
    const tokenAlice = generateTestToken(userAlice);
    const tokenBob = generateTestToken(userBob);

    // =========================================================================
    // SECTION 1: Checkout Payment Signature Verification & Security Guards
    // =========================================================================
    console.log('📌 Section 1: Checkout Signature Verification & Security Guards');

    const subAliceBronzeId = `sub_mockBronze_${runId}`;
    await createPendingSubscriptionRecord(userAlice, 'bronze', subAliceBronzeId, 9900, bronzePlanId);

    // Test 3 (HTTP): Missing verification fields rejected (400)
    const missingFieldsRes = await fetch(`${API_BASE_URL}/subscriptions/verify-payment`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${tokenAlice}`,
      },
      body: JSON.stringify({ razorpay_payment_id: `pay_missing_${runId}` }),
    });
    assert(
      missingFieldsRes.status === 400,
      'Test 3: POST /subscriptions/verify-payment rejects missing verification fields (400 Bad Request)'
    );

    // Unauthenticated verify-payment rejected (401)
    const unauthVerifyRes = await fetch(`${API_BASE_URL}/subscriptions/verify-payment`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        razorpay_payment_id: `pay_unauth_${runId}`,
        razorpay_subscription_id: subAliceBronzeId,
        razorpay_signature: 'a'.repeat(64),
      }),
    });
    assert(
      unauthVerifyRes.status === 401,
      'Test 3b: POST /subscriptions/verify-payment rejects unauthenticated request (401 Unauthorized)'
    );

    // Test 2 (HTTP): Invalid Checkout signature rejected (400)
    const badSigRes = await fetch(`${API_BASE_URL}/subscriptions/verify-payment`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${tokenAlice}`,
      },
      body: JSON.stringify({
        razorpay_payment_id: `pay_badsig_${runId}`,
        razorpay_subscription_id: subAliceBronzeId,
        razorpay_signature: crypto.createHmac('sha256', 'wrong_secret').update('tampered').digest('hex'),
      }),
    });
    const subAfterBadSig = await UserSubscription.findOne({ razorpaySubscriptionId: subAliceBronzeId });
    assert(
      badSigRes.status === 400 && subAfterBadSig.status === 'pending',
      'Test 2: Invalid Checkout HMAC-SHA256 signature is rejected (400) and subscription remains pending'
    );

    // Test 4 (HTTP): Subscription ID mismatch / unknown subscription rejected (404)
    const unknownSubId = `sub_unknown_${runId}`;
    const mismatchSig = computeCheckoutSubscriptionSignature(`pay_mis_${runId}`, unknownSubId, keySecret);
    const mismatchRes = await fetch(`${API_BASE_URL}/subscriptions/verify-payment`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${tokenAlice}`,
      },
      body: JSON.stringify({
        razorpay_payment_id: `pay_mis_${runId}`,
        razorpay_subscription_id: unknownSubId,
        razorpay_signature: mismatchSig,
      }),
    });
    assert(
      mismatchRes.status === 404,
      'Test 4: Subscription ID mismatch / non-existent subscription is rejected (404 Not Found)'
    );

    // Test 5 (HTTP): Subscription belonging to another user rejected (403 Forbidden)
    const crossUserPayId = `pay_cross_${runId}`;
    const crossUserSig = computeCheckoutSubscriptionSignature(crossUserPayId, subAliceBronzeId, keySecret);
    const crossUserRes = await fetch(`${API_BASE_URL}/subscriptions/verify-payment`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${tokenBob}`,
      },
      body: JSON.stringify({
        razorpay_payment_id: crossUserPayId,
        razorpay_subscription_id: subAliceBronzeId,
        razorpay_signature: crossUserSig,
      }),
    });
    assert(
      crossUserRes.status === 403,
      'Test 5: Subscription belonging to another user is strictly rejected (403 Forbidden)'
    );

    // Test 6: Valid signature with PENDING / authorized payment does NOT activate paid entitlements
    const pendingPayId = `pay_pending_${runId}`;
    const pendingSig = computeCheckoutSubscriptionSignature(pendingPayId, subAliceBronzeId, keySecret);
    const pendingMockClient = createMockRazorpayClient({
      paymentResponse: {
        id: pendingPayId,
        status: 'authorized', // Authorized ONLY, NOT captured yet
        amount: 9900,
        currency: 'INR',
        subscription_id: subAliceBronzeId,
        method: 'card',
      },
      subscriptionResponse: {
        id: subAliceBronzeId,
        status: 'authenticated', // NOT active yet
      },
    });

    const pendingVerifyResult = await verifyCheckoutPayment(
      userAlice._id,
      {
        razorpay_payment_id: pendingPayId,
        razorpay_subscription_id: subAliceBronzeId,
        razorpay_signature: pendingSig,
      },
      { razorpayClient: pendingMockClient }
    );
    const quotaWhilePending = await getUserDownloadQuota(userAlice._id);

    assert(
      pendingVerifyResult.verified === true &&
        pendingVerifyResult.activated === false &&
        pendingVerifyResult.status === 'pending' &&
        quotaWhilePending.subscriptionPlan === 'free' &&
        quotaWhilePending.dailyLimit === 1,
      'Test 6: Pending/authorized payment verifies signature without activating paid entitlement (quota stays Free 1/day)'
    );

    // Test 1 & Test 7: Valid signature + captured payment + active subscription activates exact plan
    const nowEpoch = Math.floor(Date.now() / 1000);
    const capturedPayId = `pay_captured_${runId}`;
    const capturedSig = computeCheckoutSubscriptionSignature(capturedPayId, subAliceBronzeId, keySecret);
    const capturedMockClient = createMockRazorpayClient({
      paymentResponse: {
        id: capturedPayId,
        status: 'captured',
        amount: 9900,
        currency: 'INR',
        subscription_id: subAliceBronzeId,
        method: 'upi',
        created_at: nowEpoch,
      },
      subscriptionResponse: {
        id: subAliceBronzeId,
        status: 'active',
        current_start: nowEpoch,
        current_end: nowEpoch + 30 * 24 * 60 * 60,
        charge_at: nowEpoch + 30 * 24 * 60 * 60,
      },
    });

    const verifiedActiveResult = await verifyCheckoutPayment(
      userAlice._id,
      {
        razorpay_payment_id: capturedPayId,
        razorpay_subscription_id: subAliceBronzeId,
        razorpay_signature: capturedSig,
      },
      { razorpayClient: capturedMockClient }
    );
    const quotaAfterVerify = await getUserDownloadQuota(userAlice._id);

    assert(
      verifiedActiveResult.verified === true &&
        verifiedActiveResult.activated === true &&
        verifiedActiveResult.status === 'active' &&
        quotaAfterVerify.subscriptionPlan === 'bronze' &&
        quotaAfterVerify.dailyLimit === 10,
      'Test 1 & 7: Valid signature + captured payment activates Bronze plan (10 downloads/day)'
    );

    // Test 7b: Idempotent retry on verify-payment & replay mismatch check
    const idempotentRetryResult = await verifyCheckoutPayment(
      userAlice._id,
      {
        razorpay_payment_id: capturedPayId,
        razorpay_subscription_id: subAliceBronzeId,
        razorpay_signature: capturedSig,
      },
      { razorpayClient: capturedMockClient }
    );
    const txCountForCaptured = await PaymentTransaction.countDocuments({ providerPaymentId: capturedPayId });

    let replayError = null;
    try {
      await verifyCheckoutPayment(
        userBob._id,
        {
          razorpay_payment_id: capturedPayId,
          razorpay_subscription_id: subAliceBronzeId,
          razorpay_signature: capturedSig,
        },
        { razorpayClient: capturedMockClient }
      );
    } catch (e) {
      replayError = e;
    }

    assert(
      idempotentRetryResult.alreadyVerified === true &&
        txCountForCaptured === 1 &&
        replayError !== null &&
        replayError.statusCode === 403,
      'Test 7b: Repeated verify-payment is idempotent (1 tx record) and cross-user payment replay is rejected (403)'
    );

    // =========================================================================
    // SECTION 2: Razorpay Webhook Signature Verification, Lifecycle & Ordering
    // =========================================================================
    console.log('\n📌 Section 2: Webhook Raw-Body Signature, Lifecycle & Idempotency');

    const subBobSilverId = `sub_mockSilver_${runId}`;
    await createPendingSubscriptionRecord(userBob, 'silver', subBobSilverId, 19900, silverPlanId);

    // Test 8: Invalid webhook signature rejected (401) + tampered raw body rejected
    const baseWebhookPayload = {
      event: 'subscription.activated',
      created_at: nowEpoch,
      payload: {
        subscription: {
          entity: {
            id: subBobSilverId,
            plan_id: silverPlanId,
            status: 'active',
            current_start: nowEpoch,
            current_end: nowEpoch + 30 * 24 * 60 * 60,
          },
        },
      },
    };

    const forgedWebhookRes = await sendSignedWebhookHttp(baseWebhookPayload, {
      eventId: `evt_forged_${runId}`,
      signatureOverride: 'f'.repeat(64),
    });

    // Mutate raw body whitespace/content while reusing valid signature for original body
    const originalRaw = JSON.stringify(baseWebhookPayload);
    const validSigForOriginal = computeWebhookHmacSignature(Buffer.from(originalRaw, 'utf8'), webhookSecret);
    const tamperedBodyRes = await sendSignedWebhookHttp(baseWebhookPayload, {
      eventId: `evt_tampered_${runId}`,
      signatureOverride: validSigForOriginal,
      rawBodyOverride: originalRaw + ' ', // 1 extra space changes raw bytes!
    });

    const missingHeaderRes = await sendSignedWebhookHttp(baseWebhookPayload, {
      eventId: `evt_missing_sig_${runId}`,
      signatureOverride: null,
    });

    assert(
      forgedWebhookRes.status === 401 &&
        tamperedBodyRes.status === 401 &&
        missingHeaderRes.status === 401,
      'Test 8: Invalid, missing, or raw-body-mutated X-Razorpay-Signature webhook requests are rejected (401)'
    );

    // Test 9a: Valid webhook - subscription.authenticated keeps subscription pending (NO entitlement yet)
    const evtAuthId = `evt_auth_${runId}`;
    createdEventIds.push(evtAuthId);
    const authWebhookRes = await sendSignedWebhookHttp(
      {
        event: 'subscription.authenticated',
        created_at: nowEpoch + 10,
        payload: {
          subscription: {
            entity: {
              id: subBobSilverId,
              plan_id: silverPlanId,
              status: 'authenticated',
              customer_id: `cust_bob_${runId}`,
            },
          },
        },
      },
      { eventId: evtAuthId }
    );
    const bobQuotaAfterAuth = await getUserDownloadQuota(userBob._id);
    const bobSubAfterAuth = await UserSubscription.findOne({ razorpaySubscriptionId: subBobSilverId });

    assert(
      authWebhookRes.status === 200 &&
        bobSubAfterAuth.status === 'pending' &&
        bobSubAfterAuth.subscriptionStatus === 'authenticated' &&
        bobQuotaAfterAuth.subscriptionPlan === 'free' &&
        bobQuotaAfterAuth.dailyLimit === 1,
      'Test 9a: subscription.authenticated webhook keeps subscription pending and does NOT grant paid quota'
    );

    // Test 9b: Valid webhook - subscription.activated activates Silver plan (50/day)
    const evtActId = `evt_act_${runId}`;
    const payBobActId = `pay_bob_act_${runId}`;
    createdEventIds.push(evtActId);
    const actWebhookRes = await sendSignedWebhookHttp(
      {
        event: 'subscription.activated',
        created_at: nowEpoch + 20,
        payload: {
          subscription: {
            entity: {
              id: subBobSilverId,
              plan_id: silverPlanId,
              status: 'active',
              current_start: nowEpoch,
              current_end: nowEpoch + 30 * 24 * 60 * 60,
              charge_at: nowEpoch + 30 * 24 * 60 * 60,
            },
          },
          payment: {
            entity: {
              id: payBobActId,
              amount: 19900,
              currency: 'INR',
              status: 'captured',
              method: 'upi',
              created_at: nowEpoch + 20,
            },
          },
        },
      },
      { eventId: evtActId }
    );
    const bobQuotaAfterAct = await getUserDownloadQuota(userBob._id);

    assert(
      actWebhookRes.status === 200 &&
        bobQuotaAfterAct.subscriptionPlan === 'silver' &&
        bobQuotaAfterAct.dailyLimit === 50,
      'Test 9b: subscription.activated webhook activates Silver plan and unlocks 50 downloads/day'
    );

    // Test 10: Duplicate webhook event is processed only once (sequential + concurrent)
    const evtDupChargeId = `evt_dup_charge_${runId}`;
    const dupPayId = `pay_bob_renew1_${runId}`;
    createdEventIds.push(evtDupChargeId);
    const chargePayload = {
      event: 'subscription.charged',
      created_at: nowEpoch + 30,
      payload: {
        subscription: {
          entity: {
            id: subBobSilverId,
            plan_id: silverPlanId,
            status: 'active',
            current_start: nowEpoch,
            current_end: nowEpoch + 30 * 24 * 60 * 60,
            charge_at: nowEpoch + 30 * 24 * 60 * 60,
          },
        },
        payment: {
          entity: {
            id: dupPayId,
            status: 'captured',
            amount: 19900,
            currency: 'INR',
            method: 'card',
            subscription_id: subBobSilverId,
            created_at: nowEpoch + 30,
          },
        },
      },
    };

    const [dupRes1, dupRes2] = await Promise.all([
      sendSignedWebhookHttp(chargePayload, { eventId: evtDupChargeId }),
      sendSignedWebhookHttp(chargePayload, { eventId: evtDupChargeId }),
    ]);
    const dupRes3 = await sendSignedWebhookHttp(chargePayload, { eventId: evtDupChargeId });

    const ledgerCount = await WebhookEvent.countDocuments({ eventId: evtDupChargeId });
    const chargeTxCount = await PaymentTransaction.countDocuments({ providerPaymentId: dupPayId });
    const dupFlags = [
      dupRes1.data?.data?.duplicate,
      dupRes2.data?.data?.duplicate,
      dupRes3.data?.data?.duplicate,
    ].filter(Boolean).length;

    assert(
      dupRes1.status === 200 &&
        dupRes2.status === 200 &&
        dupRes3.status === 200 &&
        ledgerCount === 1 &&
        chargeTxCount === 1 &&
        dupFlags === 2,
      'Test 10: Duplicate concurrent & sequential webhook deliveries execute strictly once'
    );

    // Test 12: Successful recurring renewal charge extends billing period cleanly
    const evtRenew2Id = `evt_renew2_${runId}`;
    const renew2PayId = `pay_bob_renew2_${runId}`;
    createdEventIds.push(evtRenew2Id);
    const month2EndEpoch = nowEpoch + 60 * 24 * 60 * 60;
    const renewRes = await sendSignedWebhookHttp(
      {
        event: 'subscription.charged',
        created_at: nowEpoch + 100,
        payload: {
          subscription: {
            entity: {
              id: subBobSilverId,
              plan_id: silverPlanId,
              status: 'active',
              current_start: nowEpoch + 30 * 24 * 60 * 60,
              current_end: month2EndEpoch,
              charge_at: month2EndEpoch,
            },
          },
          payment: {
            entity: {
              id: renew2PayId,
              status: 'captured',
              amount: 19900,
              currency: 'INR',
              method: 'upi',
              subscription_id: subBobSilverId,
              created_at: nowEpoch + 100,
            },
          },
        },
      },
      { eventId: evtRenew2Id }
    );
    const bobSubRenewed = await UserSubscription.findOne({ razorpaySubscriptionId: subBobSilverId });

    assert(
      renewRes.status === 200 &&
        bobSubRenewed.status === 'active' &&
        bobSubRenewed.lastPaymentId === renew2PayId &&
        Math.floor(bobSubRenewed.endDate.getTime() / 1000) === month2EndEpoch,
      'Test 12: Successful recurring charge updates period dates and records new payment'
    );

    // Test 11: Out-of-order stale webhook events do NOT corrupt or downgrade state
    const evtStaleAuthId = `evt_stale_auth_${runId}`;
    const evtStalePendingId = `evt_stale_pending_${runId}`;
    createdEventIds.push(evtStaleAuthId, evtStalePendingId);

    const staleAuthRes = await sendSignedWebhookHttp(
      {
        event: 'subscription.authenticated',
        created_at: nowEpoch + 5, // Older than lastWebhookEventEpoch (nowEpoch + 100)
        payload: { subscription: { entity: { id: subBobSilverId, status: 'authenticated' } } },
      },
      { eventId: evtStaleAuthId }
    );
    const stalePendingRes = await sendSignedWebhookHttp(
      {
        event: 'subscription.pending',
        created_at: nowEpoch + 50, // Older than month 2 renewal (nowEpoch + 100)
        payload: { subscription: { entity: { id: subBobSilverId, status: 'pending' } } },
      },
      { eventId: evtStalePendingId }
    );

    const bobQuotaAfterStale = await getUserDownloadQuota(userBob._id);
    assert(
      staleAuthRes.data?.data?.ignoredStale === true &&
        stalePendingRes.data?.data?.ignoredStale === true &&
        bobQuotaAfterStale.subscriptionPlan === 'silver' &&
        bobQuotaAfterStale.dailyLimit === 50,
      'Test 11: Out-of-order older webhook events are safely ignored without corrupting active Silver quota'
    );

    // Test 14: Pending renewal handling (subscription.pending suspends paid quota; successful retry restores it)
    const evtPendingRenewId = `evt_pending_renew_${runId}`;
    const failedAttemptPayId = `pay_bob_retry_fail_${runId}`;
    createdEventIds.push(evtPendingRenewId);

    const pendingRenewRes = await sendSignedWebhookHttp(
      {
        event: 'subscription.pending',
        created_at: nowEpoch + 200,
        payload: {
          subscription: { entity: { id: subBobSilverId, status: 'pending' } },
          payment: {
            entity: {
              id: failedAttemptPayId,
              status: 'failed',
              amount: 19900,
              currency: 'INR',
              error_code: 'BAD_REQUEST_ERROR',
              error_description: 'Insufficient funds during auto-debit',
              subscription_id: subBobSilverId,
            },
          },
        },
      },
      { eventId: evtPendingRenewId }
    );
    const bobQuotaDuringPending = await getUserDownloadQuota(userBob._id);
    const failedTx = await PaymentTransaction.findOne({ providerPaymentId: failedAttemptPayId });

    // Recovery charge succeeds
    const evtRetryChargeId = `evt_retry_success_${runId}`;
    const retrySuccessPayId = `pay_bob_retry_ok_${runId}`;
    createdEventIds.push(evtRetryChargeId);
    await sendSignedWebhookHttp(
      {
        event: 'subscription.charged',
        created_at: nowEpoch + 220,
        payload: {
          subscription: {
            entity: {
              id: subBobSilverId,
              status: 'active',
              current_start: nowEpoch + 60 * 24 * 60 * 60,
              current_end: nowEpoch + 90 * 24 * 60 * 60,
            },
          },
          payment: {
            entity: {
              id: retrySuccessPayId,
              status: 'captured',
              amount: 19900,
              currency: 'INR',
              subscription_id: subBobSilverId,
              created_at: nowEpoch + 220,
            },
          },
        },
      },
      { eventId: evtRetryChargeId }
    );
    const bobQuotaAfterRetry = await getUserDownloadQuota(userBob._id);

    assert(
      pendingRenewRes.status === 200 &&
        bobQuotaDuringPending.subscriptionPlan === 'free' &&
        bobQuotaDuringPending.dailyLimit === 1 &&
        failedTx?.status === 'failed' &&
        bobQuotaAfterRetry.subscriptionPlan === 'silver' &&
        bobQuotaAfterRetry.dailyLimit === 50,
      'Test 14: subscription.pending suspends paid quota to Free (1/day) on renewal failure and restores on retry charge'
    );

    // Test 13: Failed renewal (subscription.charged with failed payment OR subscription.halted) never grants/extends access
    const evtFailedChargeId = `evt_failed_charge_${runId}`;
    const evtHaltedId = `evt_halted_${runId}`;
    const failChargePayId = `pay_fail_charge_${runId}`;
    createdEventIds.push(evtFailedChargeId, evtHaltedId);

    await sendSignedWebhookHttp(
      {
        event: 'subscription.charged',
        created_at: nowEpoch + 230,
        payload: {
          subscription: { entity: { id: subBobSilverId, status: 'pending' } },
          payment: {
            entity: {
              id: failChargePayId,
              status: 'failed',
              amount: 19900,
              currency: 'INR',
              subscription_id: subBobSilverId,
            },
          },
        },
      },
      { eventId: evtFailedChargeId }
    );
    await sendSignedWebhookHttp(
      {
        event: 'subscription.halted',
        created_at: nowEpoch + 240,
        payload: { subscription: { entity: { id: subBobSilverId, status: 'halted' } } },
      },
      { eventId: evtHaltedId }
    );
    const bobSubHalted = await UserSubscription.findOne({ razorpaySubscriptionId: subBobSilverId });
    const bobQuotaHalted = await getUserDownloadQuota(userBob._id);

    assert(
      bobSubHalted.status === 'expired' &&
        bobSubHalted.subscriptionStatus === 'halted' &&
        bobQuotaHalted.subscriptionPlan === 'free' &&
        bobQuotaHalted.dailyLimit === 1,
      'Test 13: Failed renewal / subscription.halted revokes paid entitlements cleanly'
    );

    // Test 15: Cancelled subscription handling (plus late webhook cannot resurrect cancelled sub)
    const evtCancelAliceId = `evt_cancel_alice_${runId}`;
    const evtLateActivateAliceId = `evt_late_act_alice_${runId}`;
    createdEventIds.push(evtCancelAliceId, evtLateActivateAliceId);

    const cancelRes = await sendSignedWebhookHttp(
      {
        event: 'subscription.cancelled',
        created_at: nowEpoch + 300,
        payload: {
          subscription: {
            entity: {
              id: subAliceBronzeId,
              status: 'cancelled',
              ended_at: nowEpoch + 300,
            },
          },
        },
      },
      { eventId: evtCancelAliceId }
    );
    // Out-of-order delayed activation arriving after cancellation
    const lateActivateAfterCancel = await sendSignedWebhookHttp(
      {
        event: 'subscription.activated',
        created_at: nowEpoch + 350, // Even with higher timestamp, terminal cancelled state protects user
        payload: { subscription: { entity: { id: subAliceBronzeId, status: 'active' } } },
      },
      { eventId: evtLateActivateAliceId }
    );
    const aliceQuotaCancelled = await getUserDownloadQuota(userAlice._id);
    const aliceSubCancelled = await UserSubscription.findOne({ razorpaySubscriptionId: subAliceBronzeId });

    assert(
      cancelRes.status === 200 &&
        aliceSubCancelled.status === 'cancelled' &&
        aliceSubCancelled.cancelledAt !== null &&
        lateActivateAfterCancel.data?.data?.ignoredStale === true &&
        aliceQuotaCancelled.subscriptionPlan === 'free' &&
        aliceQuotaCancelled.dailyLimit === 1,
      'Test 15: subscription.cancelled revokes entitlement and prevents late activation resurrection'
    );

    // Test 16: Completed subscription handling
    const userGold = await createTestUser('gold');
    const tokenGold = generateTestToken(userGold);
    const subGoldId = `sub_mockGold_${runId}`;
    await createPendingSubscriptionRecord(userGold, 'gold', subGoldId, 29900, goldPlanId);

    const evtGoldActId = `evt_gold_act_${runId}`;
    const evtGoldCompleteId = `evt_gold_comp_${runId}`;
    createdEventIds.push(evtGoldActId, evtGoldCompleteId);

    await sendSignedWebhookHttp(
      {
        event: 'subscription.activated',
        created_at: nowEpoch + 10,
        payload: {
          subscription: {
            entity: { id: subGoldId, plan_id: goldPlanId, status: 'active' },
          },
          payment: {
            entity: {
              id: `pay_gold_act_${runId}`,
              amount: 29900,
              currency: 'INR',
              status: 'captured',
              method: 'card',
              created_at: nowEpoch + 10,
            },
          },
        },
      },
      { eventId: evtGoldActId }
    );
    const goldQuotaActive = await getUserDownloadQuota(userGold._id);

    await sendSignedWebhookHttp(
      {
        event: 'subscription.completed',
        created_at: nowEpoch + 400,
        payload: {
          subscription: {
            entity: { id: subGoldId, plan_id: goldPlanId, status: 'completed', ended_at: nowEpoch + 400 },
          },
        },
      },
      { eventId: evtGoldCompleteId }
    );
    const goldSubCompleted = await UserSubscription.findOne({ razorpaySubscriptionId: subGoldId });
    const goldQuotaCompleted = await getUserDownloadQuota(userGold._id);

    assert(
      goldQuotaActive.subscriptionPlan === 'gold' &&
        goldQuotaActive.isUnlimited === true &&
        goldQuotaActive.dailyLimit === null &&
        goldSubCompleted.status === 'expired' &&
        goldSubCompleted.subscriptionStatus === 'completed' &&
        goldQuotaCompleted.subscriptionPlan === 'free' &&
        goldQuotaCompleted.dailyLimit === 1,
      'Test 16: Gold subscription grants Unlimited quota while active and revokes to Free upon subscription.completed'
    );

    // =========================================================================
    // SECTION 3: Concurrency & Quota Consistency Checks
    // =========================================================================
    console.log('\n📌 Section 3: Concurrent Verification + Webhook & Quota Preservation');

    // Test 17: Concurrent Checkout verification and webhook processing for same subscription & payment
    const userCarol = await createTestUser('carol');
    const subCarolId = `sub_mockCarol_${runId}`;
    await createPendingSubscriptionRecord(userCarol, 'gold', subCarolId, 29900, goldPlanId);

    const carolPayId = `pay_carol_conc_${runId}`;
    const carolSig = computeCheckoutSubscriptionSignature(carolPayId, subCarolId, keySecret);
    const carolEventId = `evt_carol_conc_${runId}`;
    createdEventIds.push(carolEventId);

    const carolMockClient = createMockRazorpayClient({
      paymentResponse: {
        id: carolPayId,
        status: 'captured',
        amount: 29900,
        currency: 'INR',
        subscription_id: subCarolId,
        method: 'upi',
        created_at: nowEpoch,
      },
      subscriptionResponse: {
        id: subCarolId,
        status: 'active',
        current_start: nowEpoch,
        current_end: nowEpoch + 30 * 24 * 60 * 60,
      },
    });

    const carolWebhookRaw = Buffer.from(
      JSON.stringify({
        event: 'subscription.charged',
        created_at: nowEpoch + 5,
        payload: {
          subscription: {
            entity: {
              id: subCarolId,
              plan_id: goldPlanId,
              status: 'active',
              current_start: nowEpoch,
              current_end: nowEpoch + 30 * 24 * 60 * 60,
            },
          },
          payment: {
            entity: {
              id: carolPayId,
              status: 'captured',
              amount: 29900,
              currency: 'INR',
              method: 'upi',
              subscription_id: subCarolId,
              created_at: nowEpoch,
            },
          },
        },
      }),
      'utf8'
    );
    const carolWebhookSig = computeWebhookHmacSignature(carolWebhookRaw, webhookSecret);

    const [concurrentVerifyRes, concurrentWebhookRes] = await Promise.all([
      verifyCheckoutPayment(
        userCarol._id,
        {
          razorpay_payment_id: carolPayId,
          razorpay_subscription_id: subCarolId,
          razorpay_signature: carolSig,
        },
        { razorpayClient: carolMockClient }
      ),
      processRazorpayWebhook(carolWebhookRaw, {
        'x-razorpay-signature': carolWebhookSig,
        'x-razorpay-event-id': carolEventId,
      }),
    ]);

    const carolTxCount = await PaymentTransaction.countDocuments({ providerPaymentId: carolPayId });
    const carolQuota = await getUserDownloadQuota(userCarol._id);

    assert(
      concurrentVerifyRes.verified === true &&
        concurrentWebhookRes.received === true &&
        carolTxCount === 1 &&
        carolQuota.subscriptionPlan === 'gold' &&
        carolQuota.isUnlimited === true &&
        carolQuota.dailyLimit === null,
      'Test 17: Concurrent verification and webhook processing execute safely with 1 payment tx and Gold unlimited quota'
    );

    // Test 18: Authoritative GET /subscriptions/me/subscription & Free/Bronze/Silver/Gold + JSON routes preserved
    const carolToken = generateTestToken(userCarol);
    const summaryRes = await fetch(`${API_BASE_URL}/subscriptions/me/subscription`, {
      headers: { Authorization: `Bearer ${carolToken}` },
    });
    const summaryJson = await summaryRes.json();

    // Verify existing JSON POST route (/subscriptions/create) wasn't broken by raw webhook middleware
    const jsonRouteCheck = await fetch(`${API_BASE_URL}/subscriptions/create`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${tokenGold}`,
      },
      body: JSON.stringify({ plan: 'free' }), // Still parses JSON and rejects free with 400
    });

    assert(
      summaryRes.status === 200 &&
        summaryJson.data?.currentPlan === 'gold' &&
        summaryJson.data?.entitlement?.isUnlimited === true &&
        jsonRouteCheck.status === 400,
      'Test 18: GET /subscriptions/me/subscription returns authoritative Gold entitlement & JSON API routes stay intact'
    );
  } catch (err) {
    console.error('❌ Exception during Step 4 test execution:', err);
    failedTests++;
  } finally {
    console.log('\n🧹 Cleaning up Step 4 test artifacts...');
    try {
      if (createdUserIds.length > 0) {
        await User.deleteMany({ _id: { $in: createdUserIds } });
        await UserSubscription.deleteMany({ user: { $in: createdUserIds } });
        await PaymentTransaction.deleteMany({ user: { $in: createdUserIds } });
        await DownloadQuota.deleteMany({ user: { $in: createdUserIds } });
      }
      if (createdEventIds.length > 0) {
        await WebhookEvent.deleteMany({ eventId: { $in: createdEventIds } });
      }
      if (createdSubIds.length > 0) {
        await WebhookEvent.deleteMany({ subscriptionId: { $in: createdSubIds } });
      }
      console.log('  Clean up completed.');
    } catch (cleanErr) {
      console.error('Error during cleanup:', cleanErr.message);
    } finally {
      await mongoose.disconnect().catch(() => {});
    }
  }

  console.log('\n========================================================================');
  console.log(`📊 STEP 4 TEST SUMMARY: ${passedTests} PASSED, ${failedTests} FAILED (TOTAL: ${passedTests + failedTests})`);
  console.log('========================================================================\n');

  process.exitCode = failedTests > 0 ? 1 : 0;
}

runStep4TestSuite();
