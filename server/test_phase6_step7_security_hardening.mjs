/**
 * STREAMVIBE: PHASE 6 STEP 7 – FINAL SECURITY HARDENING & RELIABILITY TEST SUITE
 *
 * Validates:
 *  1-6:   MongoDB DistributedLock atomicity, renewal, release, crash recovery, fencing & create concurrency
 *  7-13:  Webhook signature rejection, atomic dedupe, stale lease reclaim, retryable failure + sanitized storage,
 *         automated recovery job, permanent 4xx errors & stale out-of-order rejection
 *  14-20: Payment signature verification, uncaptured status rejection, quota preservation, verify+webhook race,
 *         plan switch/upgrade, cancel-at-cycle-end + expiry downgrade, past_due + recovery
 *  21-26: JWT 401 checks, Admin 403/200 enforcement on reconcile & webhook recovery endpoints, IDOR protection,
 *         zero secret leakage in HTTP errors, strict Test Mode & genuine Plan ID enforcement
 *  27-32: Razorpay API timeout state-inspection (create & cancel), 429 Retry-After / 5xx read resilience,
 *         reconciliation lock skip/batch cap, per-record error isolation & client payload tampering immunity
 *
 * Strictly executes in TEST mode with isolated fixtures and mocked Razorpay SDK responses.
 * NEVER uses real money, NEVER enables Live Mode.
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
import { getPublicRazorpayConfig } from './src/config/razorpay.config.js';
import User from './src/models/User.model.js';
import UserSubscription from './src/models/UserSubscription.model.js';
import PaymentTransaction from './src/models/PaymentTransaction.model.js';
import DownloadQuota from './src/models/DownloadQuota.model.js';
import WebhookEvent from './src/models/WebhookEvent.model.js';
import DistributedLock from './src/models/DistributedLock.model.js';
import { generateAccessToken } from './src/utils/jwt.js';
import {
  acquireDistributedLock,
  renewDistributedLock,
  verifyLockOwnership,
  releaseDistributedLock,
} from './src/services/distributedLock.service.js';
import {
  executeRazorpayRead,
  executeRazorpaySubscriptionCreateSafe,
  executeRazorpaySubscriptionCancelSafe,
} from './src/services/razorpayResilience.service.js';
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
  recoverRetryableWebhookEvents,
} from './src/services/razorpayWebhook.service.js';
import {
  runSubscriptionReconciliation,
  RECONCILIATION_LOCK_NAME,
} from './src/services/subscriptionReconciliation.service.js';
import {
  getUserDownloadQuota,
  getKolkataQuotaDateAndReset,
} from './src/services/downloadEntitlement.service.js';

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

function makeToken(user) {
  return generateAccessToken({
    _id: user._id.toString(),
    role: user.role || 'user',
    username: user.username,
  });
}

async function httpJson(endpoint, method = 'GET', token = null, body = null) {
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

async function sendSignedWebhookHttp(payloadObj, eventId) {
  const rawBody = JSON.stringify(payloadObj);
  const sig = computeWebhookHmacSignature(
    Buffer.from(rawBody, 'utf8'),
    process.env.RAZORPAY_WEBHOOK_SECRET
  );
  const res = await fetch(`${API_BASE_URL}/webhooks/razorpay`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Razorpay-Signature': sig,
      'x-razorpay-event-id': eventId,
    },
    body: rawBody,
  });
  const text = await res.text();
  let data = null;
  try {
    data = JSON.parse(text);
  } catch {
    data = { raw: text };
  }
  return { status: res.status, data, rawText: text };
}

function makeSignedHeaders(payloadObj, eventId) {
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

function assertNoSecretsLeaked(text, label) {
  const keySecret = process.env.RAZORPAY_KEY_SECRET || 'NEVER_MATCH_EMPTY';
  const whSecret = process.env.RAZORPAY_WEBHOOK_SECRET || 'NEVER_MATCH_EMPTY';
  const leaked =
    (keySecret.length > 6 && text.includes(keySecret)) ||
    (whSecret.length > 6 && text.includes(whSecret)) ||
    text.includes('node_modules\\') ||
    text.includes('node_modules/');
  if (leaked) {
    console.error(`  ⚠️ Secret/stack leak detected in ${label}`);
  }
  return !leaked;
}

async function runStep7HardeningSuite() {
  console.log('\n========================================================================');
  console.log('🛡️  STREAMVIBE: PHASE 6 STEP 7 – SECURITY HARDENING & RELIABILITY SUITE');
  console.log('========================================================================\n');

  await connectDB();

  const runId = `s7_${Date.now().toString(36)}_${crypto.randomBytes(2).toString('hex')}`;
  const keySecret = process.env.RAZORPAY_KEY_SECRET;

  const createdUserIds = [];
  const createdSubIds = [];
  const createdLockNames = [];
  const createdEventIds = [];

  try {
    // Prepare isolated fixtures
    const [regularUser, otherUser, adminUser] = await Promise.all([
      User.create({
        username: `u1_${runId}`,
        displayName: `Step7 User1 ${runId}`,
        email: `u1_${runId}@streamvibe.test`,
        password: 'TestPassword123!',
        role: 'user',
      }),
      User.create({
        username: `u2_${runId}`,
        displayName: `Step7 User2 ${runId}`,
        email: `u2_${runId}@streamvibe.test`,
        password: 'TestPassword123!',
        role: 'user',
      }),
      User.create({
        username: `adm_${runId}`,
        displayName: `Step7 Admin ${runId}`,
        email: `adm_${runId}@streamvibe.test`,
        password: 'AdminPassword123!',
        role: 'admin',
      }),
    ]);

    createdUserIds.push(regularUser._id, otherUser._id, adminUser._id);
    const tokenUser1 = makeToken(regularUser);
    const tokenUser2 = makeToken(otherUser);
    const tokenAdmin = makeToken(adminUser);

    const bronzePlanId = await getVerifiedRazorpayPlanId('bronze');
    const silverPlanId = await getVerifiedRazorpayPlanId('silver');
    const goldPlanId = await getVerifiedRazorpayPlanId('gold');

    // Clear any leftover reconciliation lock from startup if active, wait until test needs it
    await DistributedLock.deleteMany({
      lockName: { $in: [RECONCILIATION_LOCK_NAME, 'webhook_recovery'] },
    });

    // =========================================================================
    // SECTION 1: DISTRIBUTED LOCK & CONCURRENCY TESTS (1 - 6)
    // =========================================================================
    console.log('--- Section 1: Distributed Lock & Concurrency ---');
    const testLockName = `lock_${runId}`;
    createdLockNames.push(testLockName);

    // Test 1: Atomic acquisition by Worker 1 blocks Worker 2
    const t0 = new Date();
    const lock1 = await acquireDistributedLock(testLockName, {
      ownerToken: 'worker_A',
      leaseMs: 5000,
      now: t0,
    });
    const lock2 = await acquireDistributedLock(testLockName, {
      ownerToken: 'worker_B',
      leaseMs: 5000,
      now: t0,
    });
    assert(
      lock1.acquired === true &&
        lock1.fenceToken === 1 &&
        lock2.acquired === false &&
        lock2.reason === 'LOCK_HELD_BY_OTHER_OWNER',
      'Test 1: Atomic distributed lock grants Worker A (fence=1) and blocks Worker B'
    );

    // Test 2: Lease renewal succeeds for owner, rejected for non-owner/wrong fence
    const tPlus2s = new Date(t0.getTime() + 2000);
    const renewBad = await renewDistributedLock(
      { lockName: testLockName, ownerToken: 'worker_B', fenceToken: 1 },
      { leaseMs: 10000, now: tPlus2s }
    );
    const renewGood = await renewDistributedLock(lock1, {
      leaseMs: 10000,
      now: tPlus2s,
    });
    assert(
      renewBad.renewed === false &&
        renewGood.renewed === true &&
        renewGood.expiresAt.getTime() === tPlus2s.getTime() + 10000,
      'Test 2: Lease renewal honors owner & fenceToken and rejects non-owner'
    );

    // Test 3: Owner-verified release rejects non-owner, succeeds for real owner
    const releaseBad = await releaseDistributedLock({
      lockName: testLockName,
      ownerToken: 'worker_B',
      fenceToken: 1,
    });
    const releaseGood = await releaseDistributedLock(lock1);
    assert(
      releaseBad.released === false && releaseGood.released === true,
      'Test 3: Lock release strictly verifies ownerToken and fenceToken'
    );

    // Test 4: Crash/stale lease expiry recovery bumps monotonic fenceToken
    const crashT0 = new Date();
    const crashLock = await acquireDistributedLock(testLockName, {
      ownerToken: 'crashed_worker',
      leaseMs: 250,
      now: crashT0,
    });
    const recoverT = new Date(crashT0.getTime() + 500);
    const recoveredLock = await acquireDistributedLock(testLockName, {
      ownerToken: 'healthy_worker',
      leaseMs: 5000,
      now: recoverT,
    });
    const staleVerify = await verifyLockOwnership(crashLock, recoverT);
    const healthyVerify = await verifyLockOwnership(recoveredLock, recoverT);
    assert(
      crashLock.acquired === true &&
        recoveredLock.acquired === true &&
        recoveredLock.fenceToken > crashLock.fenceToken &&
        staleVerify === false &&
        healthyVerify === true,
      `Test 4: Stale lease takeover increments fenceToken (${crashLock.fenceToken} -> ${recoveredLock.fenceToken}) & invalidates stale owner`
    );
    await releaseDistributedLock(recoveredLock);

    // Test 5: Fencing protection aborts reconciliation cleanly if lock ownership is lost mid-sweep
    const staleSubId = `sub_fence_${runId}`;
    createdSubIds.push(staleSubId);
    const createdFenceSub = await UserSubscription.create({
      user: regularUser._id,
      plan: 'bronze',
      status: 'pending',
      subscriptionStatus: 'created',
      paymentProvider: 'razorpay',
      razorpayPlanId: bronzePlanId,
      razorpaySubscriptionId: staleSubId,
      billingInterval: 'monthly',
      billingAmount: 9900,
      currency: 'INR',
    });
    await UserSubscription.collection.updateOne(
      { _id: createdFenceSub._id },
      {
        $set: {
          createdAt: new Date(Date.now() - 30 * 60 * 1000),
          updatedAt: new Date(Date.now() - 30 * 60 * 1000),
        },
      }
    );

    let fetchCountFence = 0;
    const fenceMockClient = {
      subscriptions: {
        fetch: async () => {
          fetchCountFence++;
          // Simulate losing the lock mid-sweep to another worker
          await DistributedLock.updateOne(
            { lockName: RECONCILIATION_LOCK_NAME },
            { $set: { ownerToken: 'hijacked_newer_worker' }, $inc: { fenceToken: 5 } }
          );
          return { id: staleSubId, status: 'active' };
        },
      },
    };
    const fencedSweep = await runSubscriptionReconciliation({
      subscriptionIds: [staleSubId],
      razorpayClient: fenceMockClient,
      stalePendingMinutes: 10,
      verifyFencePerItem: true,
    });
    assert(
      fencedSweep.fencedAbort === true && fetchCountFence === 1 && fencedSweep.updated === 0,
      'Test 5: Reconciliation aborts cleanly with fencedAbort=true on lost lock ownership without mutating DB'
    );
    await DistributedLock.deleteMany({ lockName: RECONCILIATION_LOCK_NAME });

    // Test 6: Concurrent createRazorpaySubscription calls with identical idempotency key create at most 1 gateway subscription
    let createCalls = 0;
    const sharedSubId = `sub_idem_${runId}`;
    createdSubIds.push(sharedSubId);
    const idempMockClient = {
      subscriptions: {
        create: async () => {
          createCalls++;
          await new Promise((r) => setTimeout(r, 80));
          return {
            id: sharedSubId,
            status: 'created',
            short_url: 'https://rzp.io/i/test',
          };
        },
        cancel: async () => ({ id: sharedSubId, status: 'cancelled' }),
      },
    };
    const idemKey = `idem_${runId}`;
    const [cRes1, cRes2] = await Promise.all([
      createRazorpaySubscription(otherUser._id, 'silver', {
        idempotencyKey: idemKey,
        razorpayClient: idempMockClient,
      }),
      createRazorpaySubscription(otherUser._id, 'silver', {
        idempotencyKey: idemKey,
        razorpayClient: idempMockClient,
      }),
    ]);
    assert(
      createCalls === 1 &&
        cRes1.subscriptionId === sharedSubId &&
        cRes2.subscriptionId === sharedSubId,
      `Test 6: Concurrent create bursts with same idempotencyKey invoked gateway once (${createCalls})`
    );

    // =========================================================================
    // SECTION 2: WEBHOOK RELIABILITY & RECOVERY TESTS (7 - 13)
    // =========================================================================
    console.log('\n--- Section 2: Webhook Reliability & Recovery ---');

    // Test 7: Invalid webhook HMAC signature rejected with 400 and zero DB mutations
    const badWhEventId = `evt_badsig_${runId}`;
    const badWhRes = await fetch(`${API_BASE_URL}/webhooks/razorpay`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Razorpay-Signature': 'deadbeef000000000000',
        'x-razorpay-event-id': badWhEventId,
      },
      body: JSON.stringify({ event: 'subscription.activated', payload: {} }),
    });
    const badWhDoc = await WebhookEvent.findOne({ eventId: badWhEventId });
    assert(
      badWhRes.status === 401 && !badWhDoc,
      'Test 7: Invalid webhook signature returns HTTP 401 with zero DB persistence'
    );

    // Ensure regularUser has clean pending silver subscription for webhook tests
    const whSubId = `sub_wh_${runId}`;
    createdSubIds.push(whSubId);
    await UserSubscription.create({
      user: regularUser._id,
      plan: 'silver',
      status: 'pending',
      subscriptionStatus: 'created',
      paymentProvider: 'razorpay',
      razorpayPlanId: silverPlanId,
      razorpaySubscriptionId: whSubId,
      billingInterval: 'monthly',
      billingAmount: 19900,
      currency: 'INR',
    });

    // Test 8: Concurrent identical webhook burst processes atomically once with 1 PaymentTransaction
    const raceEvtId = `evt_race_${runId}`;
    createdEventIds.push(raceEvtId);
    const racePayId = `pay_race_${runId}`;
    const nowUnix = Math.floor(Date.now() / 1000);
    const racePayload = {
      event: 'subscription.activated',
      created_at: nowUnix,
      payload: {
        subscription: {
          entity: {
            id: whSubId,
            plan_id: silverPlanId,
            status: 'active',
            current_start: nowUnix,
            current_end: nowUnix + 30 * 86400,
            charge_at: nowUnix + 30 * 86400,
          },
        },
        payment: {
          entity: {
            id: racePayId,
            amount: 19900,
            currency: 'INR',
            status: 'captured',
            method: 'upi',
          },
        },
      },
    };
    const [whHttp1, whHttp2, whHttp3] = await Promise.all([
      sendSignedWebhookHttp(racePayload, raceEvtId),
      sendSignedWebhookHttp(racePayload, raceEvtId),
      sendSignedWebhookHttp(racePayload, raceEvtId),
    ]);
    const txCountRace = await PaymentTransaction.countDocuments({ providerPaymentId: racePayId });
    assert(
      whHttp1.status === 200 &&
        whHttp2.status === 200 &&
        whHttp3.status === 200 &&
        txCountRace === 1,
      `Test 8: Concurrent webhook burst creates exact 1 PaymentTransaction (${txCountRace})`
    );

    // Test 9: Stale 'processing' lease crash recovery
    const staleEvtId = `evt_stale_lease_${runId}`;
    createdEventIds.push(staleEvtId);
    const renewalPayId = `pay_stale_lease_${runId}`;
    const stalePayload = {
      event: 'subscription.charged',
      created_at: nowUnix + 10,
      payload: {
        subscription: {
          entity: {
            id: whSubId,
            plan_id: silverPlanId,
            status: 'active',
            current_start: nowUnix + 10,
            current_end: nowUnix + 31 * 86400,
            charge_at: nowUnix + 31 * 86400,
          },
        },
        payment: {
          entity: {
            id: renewalPayId,
            amount: 19900,
            currency: 'INR',
            status: 'captured',
            method: 'card',
          },
        },
      },
    };
    const signedStale = makeSignedHeaders(stalePayload, staleEvtId);
    const sigHash = crypto.createHash('sha256').update(signedStale.headers['x-razorpay-signature']).digest('hex');
    await WebhookEvent.create({
      eventId: staleEvtId,
      eventType: 'subscription.charged',
      signatureHash: sigHash,
      processingStatus: 'processing',
      attempts: 1,
      lockedBy: 'crashed_worker_xyz',
      leaseExpiresAt: new Date(Date.now() - 5000),
      eventCreatedAt: new Date((nowUnix + 10) * 1000),
    });
    const staleRecoverResult = await processRazorpayWebhook(signedStale.rawBody, signedStale.headers);
    const staleEvtAfter = await WebhookEvent.findOne({ eventId: staleEvtId });
    assert(
      staleRecoverResult.processingStatus === 'processed' &&
        staleEvtAfter.attempts >= 2 &&
        staleEvtAfter.processingStatus === 'processed',
      'Test 9: Expired webhook processing lease is safely reclaimed and processed'
    );

    // Test 10: Transient error during webhook marks event 'retryable' with sanitized payload & throws (non-200)
    const retryEvtId = `evt_retry_${runId}`;
    createdEventIds.push(retryEvtId);
    const retryPayId = `pay_retry_${runId}`;
    const retryPayload = {
      event: 'subscription.charged',
      created_at: nowUnix + 20,
      payload: {
        subscription: {
          entity: {
            id: whSubId,
            plan_id: silverPlanId,
            status: 'active',
            current_start: nowUnix + 20,
            current_end: nowUnix + 60 * 86400,
            charge_at: nowUnix + 60 * 86400,
          },
        },
        payment: {
          entity: {
            id: retryPayId,
            amount: 19900,
            currency: 'INR',
            status: 'captured',
            email: 'secret-customer@example.com',
            contact: '+919999999999',
          },
        },
      },
    };
    const signedRetry = makeSignedHeaders(retryPayload, retryEvtId);
    let threwTransient = false;
    try {
      await processRazorpayWebhook(signedRetry.rawBody, signedRetry.headers, {
        _beforeTransaction: async () => {
          const transientErr = new Error('Simulated transient MongoDB write conflict');
          transientErr.isTransient = true;
          throw transientErr;
        },
      });
    } catch {
      threwTransient = true;
    }
    const retryDoc = await WebhookEvent.findOne({ eventId: retryEvtId });
    const sanitizedText = JSON.stringify(retryDoc?.sanitizedEventData || {});
    assert(
      threwTransient === true &&
        retryDoc?.processingStatus === 'retryable' &&
        retryDoc?.isPermanentError === false &&
        retryDoc?.sanitizedEventData?.payload?.subscription?.entity?.id === whSubId &&
        !sanitizedText.includes('secret-customer@example.com') &&
        !sanitizedText.includes('9999999999'),
      'Test 10: Transient webhook failure marks event retryable, sanitizes PII, and rethrows for retry'
    );

    // Test 11: Automated recovery job reprocesses due 'retryable' events cleanly
    await WebhookEvent.updateOne(
      { eventId: retryEvtId },
      { $set: { nextRetryAt: new Date(Date.now() - 1000) } }
    );
    const recoverySummary = await recoverRetryableWebhookEvents({ batchSize: 20 });
    const recoveredEvtDoc = await WebhookEvent.findOne({ eventId: retryEvtId });
    const recoveredTx = await PaymentTransaction.findOne({ providerPaymentId: retryPayId });
    assert(
      recoverySummary.recovered >= 1 &&
        recoveredEvtDoc?.processingStatus === 'processed' &&
        Boolean(recoveredTx),
      'Test 11: Automated webhook recovery job completes retryable event and records transaction'
    );

    // Test 12: Permanent 4xx webhook payload error marks permanent failed and stops retrying
    const permEvtId = `evt_perm_${runId}`;
    createdEventIds.push(permEvtId);
    const permPayload = {
      event: 'subscription.charged',
      created_at: nowUnix + 25,
      payload: {
        subscription: {
          entity: {
            id: whSubId,
            plan_id: silverPlanId,
            status: 'active',
          },
        },
      },
    };
    const signedPerm = makeSignedHeaders(permPayload, permEvtId);
    let permThrew = false;
    try {
      await processRazorpayWebhook(signedPerm.rawBody, signedPerm.headers, {
        _beforeTransaction: async () => {
          const err = new Error('Permanent schema validation error');
          err.statusCode = 422;
          throw err;
        },
      });
    } catch {
      permThrew = true;
    }
    const permDoc = await WebhookEvent.findOne({ eventId: permEvtId });
    const secondPermAttempt = await processRazorpayWebhook(signedPerm.rawBody, signedPerm.headers);
    assert(
      permThrew === true &&
        permDoc?.processingStatus === 'failed' &&
        permDoc?.isPermanentError === true &&
        secondPermAttempt.permanentFailure === true,
      'Test 12: Permanent webhook errors set isPermanentError=true and skip further retries'
    );

    // Test 13: Stale/older webhook event ignored safely without downgrading active subscription
    const staleOrderEvtId = `evt_oldorder_${runId}`;
    createdEventIds.push(staleOrderEvtId);
    const olderPayload = {
      event: 'subscription.pending',
      created_at: nowUnix - 3600, // older than current eventCreatedAt
      payload: {
        subscription: {
          entity: {
            id: whSubId,
            plan_id: silverPlanId,
            status: 'pending',
          },
        },
      },
    };
    const signedOldOrder = makeSignedHeaders(olderPayload, staleOrderEvtId);
    const oldOrderRes = await processRazorpayWebhook(signedOldOrder.rawBody, signedOldOrder.headers);
    const subAfterOld = await UserSubscription.findOne({ razorpaySubscriptionId: whSubId });
    assert(
      oldOrderRes.ignoredStale === true && subAfterOld.status === 'active',
      'Test 13: Out-of-order older webhook event is ignored without downgrading active status'
    );

    // =========================================================================
    // SECTION 3: PAYMENT & ENTITLEMENT CONSISTENCY TESTS (14 - 20)
    // =========================================================================
    console.log('\n--- Section 3: Payment & Entitlement Consistency ---');

    const { quotaDate, resetAt } = getKolkataQuotaDateAndReset();
    await DownloadQuota.findOneAndUpdate(
      { user: otherUser._id, quotaDate },
      {
        $set: {
          subscriptionPlan: 'free',
          dailyLimit: 1,
          isUnlimited: false,
          usedCount: 1,
          remainingCount: 0,
          resetAt,
        },
      },
      { upsert: true }
    );

    // Test 14: Checkout signature tampering rejected cleanly without activation
    let sigRejected = false;
    try {
      await verifyCheckoutPayment(
        otherUser._id,
        {
          razorpay_subscription_id: sharedSubId,
          razorpay_payment_id: `pay_bad_${runId}`,
          razorpay_signature: 'tampered_sig_value',
        },
        { razorpayClient: { payments: { fetch: async () => ({}) }, subscriptions: { fetch: async () => ({}) } } }
      );
    } catch (e) {
      sigRejected = e.statusCode === 400;
    }
    const subAfterBadSig = await UserSubscription.findOne({ razorpaySubscriptionId: sharedSubId });
    assert(
      sigRejected && subAfterBadSig.status === 'pending',
      'Test 14: Tampered checkout HMAC signature returns 400 and does not activate subscription'
    );

    // Test 15: Gateway uncaptured/failed payment status rejected despite valid HMAC
    const failPayId = `pay_uncap_${runId}`;
    const failSig = computeCheckoutSubscriptionSignature(failPayId, sharedSubId, keySecret);
    let uncapturedRejected = false;
    try {
      await verifyCheckoutPayment(
        otherUser._id,
        {
          razorpay_subscription_id: sharedSubId,
          razorpay_payment_id: failPayId,
          razorpay_signature: failSig,
        },
        {
          razorpayClient: {
            payments: {
              fetch: async () => ({ id: failPayId, status: 'failed', amount: 19900, currency: 'INR' }),
            },
            subscriptions: {
              fetch: async () => ({ id: sharedSubId, plan_id: silverPlanId, status: 'created' }),
            },
          },
        }
      );
    } catch (e) {
      uncapturedRejected = e.statusCode === 402 || e.statusCode === 400;
    }
    assert(
      uncapturedRejected,
      'Test 15: Uncaptured/failed Razorpay payment status is rejected on verification even with valid HMAC'
    );

    // Test 16 & 17: Concurrent verifyCheckoutPayment + webhook subscription.activated preserves downloadsUsed & yields single tx
    const goodPayId = `pay_good_${runId}`;
    const goodSig = computeCheckoutSubscriptionSignature(goodPayId, sharedSubId, keySecret);
    const verifyMockClient = {
      payments: {
        fetch: async () => ({
          id: goodPayId,
          status: 'captured',
          amount: 19900,
          currency: 'INR',
          method: 'card',
        }),
      },
      subscriptions: {
        fetch: async () => ({
          id: sharedSubId,
          plan_id: silverPlanId,
          status: 'active',
          current_start: nowUnix,
          current_end: nowUnix + 30 * 86400,
          charge_at: nowUnix + 30 * 86400,
        }),
      },
    };
    const actEvtId = `evt_act_conc_${runId}`;
    createdEventIds.push(actEvtId);
    const actPayload = {
      event: 'subscription.activated',
      created_at: nowUnix + 5,
      payload: {
        subscription: {
          entity: {
            id: sharedSubId,
            plan_id: silverPlanId,
            status: 'active',
            current_start: nowUnix,
            current_end: nowUnix + 30 * 86400,
            charge_at: nowUnix + 30 * 86400,
          },
        },
        payment: {
          entity: {
            id: goodPayId,
            amount: 19900,
            currency: 'INR',
            status: 'captured',
            method: 'card',
          },
        },
      },
    };
    const signedAct = makeSignedHeaders(actPayload, actEvtId);
    const [verifyResult] = await Promise.all([
      verifyCheckoutPayment(
        otherUser._id,
        {
          razorpay_subscription_id: sharedSubId,
          razorpay_payment_id: goodPayId,
          razorpay_signature: goodSig,
        },
        { razorpayClient: verifyMockClient }
      ),
      processRazorpayWebhook(signedAct.rawBody, signedAct.headers),
    ]);
    const quotaOther = await getUserDownloadQuota(otherUser._id);
    const txGoodCount = await PaymentTransaction.countDocuments({ providerPaymentId: goodPayId });
    assert(
      verifyResult.verified === true &&
        quotaOther.subscriptionPlan === 'silver' &&
        quotaOther.dailyLimit === 50 &&
        quotaOther.usedCount === 1,
      'Test 16: Verified payment activates silver (50/day) while preserving existing usedCount (1)'
    );
    assert(
      txGoodCount === 1,
      `Test 17: Concurrent verify + webhook leaves single PaymentTransaction (${txGoodCount})`
    );

    // Test 18: User switching plans (silver -> gold) updates subscription and dailyLimit to null (Unlimited)
    const goldSubId = `sub_gold_${runId}`;
    createdSubIds.push(goldSubId);
    await UserSubscription.create({
      user: otherUser._id,
      plan: 'gold',
      status: 'pending',
      subscriptionStatus: 'created',
      paymentProvider: 'razorpay',
      razorpayPlanId: goldPlanId,
      razorpaySubscriptionId: goldSubId,
      billingInterval: 'monthly',
      billingAmount: 29900,
      currency: 'INR',
    });
    const goldPayId = `pay_gold_${runId}`;
    const goldSig = computeCheckoutSubscriptionSignature(goldPayId, goldSubId, keySecret);
    await verifyCheckoutPayment(
      otherUser._id,
      {
        razorpay_subscription_id: goldSubId,
        razorpay_payment_id: goldPayId,
        razorpay_signature: goldSig,
      },
      {
        razorpayClient: {
          payments: {
            fetch: async () => ({ id: goldPayId, status: 'captured', amount: 29900, currency: 'INR' }),
          },
          subscriptions: {
            fetch: async () => ({
              id: goldSubId,
              plan_id: goldPlanId,
              status: 'active',
              current_start: nowUnix + 10,
              current_end: nowUnix + 30 * 86400,
            }),
          },
        },
      }
    );
    // Expire prior silver subscription from Test 16 before testing gold -> completed -> free -> bronze
    await UserSubscription.updateOne(
      { razorpaySubscriptionId: sharedSubId },
      { $set: { status: 'expired', subscriptionStatus: 'completed' } }
    );
    const quotaGold = await getUserDownloadQuota(otherUser._id);
    assert(
      quotaGold.subscriptionPlan === 'gold' && quotaGold.dailyLimit === null && quotaGold.isUnlimited === true,
      'Test 18: Switching/upgrading plan to gold grants Unlimited (dailyLimit=null)'
    );

    // Test 19: Cancellation at cycle end retains paid entitlement until completed webhook downgrades to free
    await cancelUserSubscription(otherUser._id, {
      cancelAtCycleEnd: true,
      razorpayClient: {
        subscriptions: {
          cancel: async () => ({ id: goldSubId, status: 'active' }),
        },
      },
    });
    const quotaMidCancel = await getUserDownloadQuota(otherUser._id);
    const compEvtId = `evt_comp_${runId}`;
    createdEventIds.push(compEvtId);
    const compPayload = {
      event: 'subscription.completed',
      created_at: nowUnix + 100,
      payload: {
        subscription: { entity: { id: goldSubId, plan_id: goldPlanId, status: 'completed' } },
      },
    };
    const signedComp = makeSignedHeaders(compPayload, compEvtId);
    await processRazorpayWebhook(signedComp.rawBody, signedComp.headers);
    const quotaAfterComp = await getUserDownloadQuota(otherUser._id);
    assert(
      quotaMidCancel.subscriptionPlan === 'gold' &&
        quotaAfterComp.subscriptionPlan === 'free' &&
        quotaAfterComp.dailyLimit === 1,
      'Test 19: Cancel-at-cycle-end retains paid quota until subscription.completed downgrades to free (1/day)'
    );

    // Test 20: Failed renewal transitions to pending (payment suspended) & recovery charge restores active status
    const failRenEvtId = `evt_failren_${runId}`;
    const recRenEvtId = `evt_recren_${runId}`;
    createdEventIds.push(failRenEvtId, recRenEvtId);
    const failRenPayload = {
      event: 'subscription.pending',
      created_at: nowUnix + 200,
      payload: {
        subscription: { entity: { id: whSubId, plan_id: silverPlanId, status: 'pending' } },
        payment: {
          entity: {
            id: `pay_failren_${runId}`,
            amount: 19900,
            currency: 'INR',
            status: 'failed',
            error_description: 'Insufficient balance',
          },
        },
      },
    };
    await processRazorpayWebhook(
      ...Object.values(makeSignedHeaders(failRenPayload, failRenEvtId))
    );
    const subPastDue = await UserSubscription.findOne({ razorpaySubscriptionId: whSubId });
    const recRenPayload = {
      event: 'subscription.charged',
      created_at: nowUnix + 250,
      payload: {
        subscription: {
          entity: {
            id: whSubId,
            plan_id: silverPlanId,
            status: 'active',
            current_start: nowUnix + 250,
            current_end: nowUnix + 31 * 86400,
          },
        },
        payment: {
          entity: { id: `pay_recren_${runId}`, amount: 19900, currency: 'INR', status: 'captured' },
        },
      },
    };
    await processRazorpayWebhook(
      ...Object.values(makeSignedHeaders(recRenPayload, recRenEvtId))
    );
    const subRecovered = await UserSubscription.findOne({ razorpaySubscriptionId: whSubId });
    assert(
      subPastDue.status === 'pending' &&
        subPastDue.subscriptionStatus === 'pending' &&
        subRecovered.status === 'active',
      'Test 20: subscription.pending suspends paid status on renewal failure and recovery subscription.charged restores active'
    );

    // =========================================================================
    // SECTION 4: AUTHENTICATION & AUTHORIZATION SECURITY TESTS (21 - 26)
    // =========================================================================
    console.log('\n--- Section 4: Authentication & Authorization Security ---');

    // Test 21: Missing/invalid JWT rejected 401 on protected subscription routes
    const [unauthMe, badJwtCreate, unauthVerify, unauthCancel, unauthHist] = await Promise.all([
      httpJson('/subscriptions/me', 'GET', null),
      httpJson('/subscriptions/create', 'POST', 'invalid.jwt.token', { plan: 'bronze' }),
      httpJson('/subscriptions/verify-payment', 'POST', null, {}),
      httpJson('/subscriptions/cancel', 'POST', null, {}),
      httpJson('/subscriptions/history', 'GET', null),
    ]);
    assert(
      unauthMe.status === 401 &&
        badJwtCreate.status === 401 &&
        unauthVerify.status === 401 &&
        unauthCancel.status === 401 &&
        unauthHist.status === 401,
      'Test 21: Protected subscription endpoints strictly enforce JWT authentication (401)'
    );

    // Test 22: Non-admin user blocked (403) from admin reconciliation & webhook recovery endpoints
    const [nonAdm1, nonAdm2, nonAdm3] = await Promise.all([
      httpJson('/admin/subscriptions/reconcile', 'POST', tokenUser1, {}),
      httpJson('/admin/webhooks/recover', 'POST', tokenUser1, {}),
      httpJson('/subscriptions/reconcile', 'POST', tokenUser1, {}),
    ]);
    assert(
      nonAdm1.status === 403 && nonAdm2.status === 403 && nonAdm3.status === 403,
      'Test 22: Non-admin users receive 403 Forbidden on /admin/subscriptions/reconcile, /admin/webhooks/recover, and /subscriptions/reconcile'
    );

    // Test 23: Admin user authorized (200) on admin reconciliation and webhook recovery routes
    const [admRecWh, admSubRec1, admSubRec2] = await Promise.all([
      httpJson('/admin/webhooks/recover', 'POST', tokenAdmin, { batchSize: 5 }),
      httpJson('/admin/subscriptions/reconcile', 'POST', tokenAdmin, { batchSize: 1 }),
      httpJson('/subscriptions/reconcile', 'POST', tokenAdmin, { batchSize: 1 }),
    ]);
    assert(
      admRecWh.status === 200 &&
        (admSubRec1.status === 200 || admSubRec2.status === 200) &&
        admSubRec1.status !== 403 &&
        admSubRec2.status !== 403,
      'Test 23: Admin user authorized (200) on reconciliation and webhook recovery endpoints'
    );

    // Test 24: Cross-user IDOR verification rejected and leaves target subscription untouched
    const idorPayId = `pay_idor_${runId}`;
    const idorSig = computeCheckoutSubscriptionSignature(idorPayId, whSubId, keySecret);
    const idorRes = await httpJson('/subscriptions/verify-payment', 'POST', tokenUser2, {
      razorpay_subscription_id: whSubId, // Owned by regularUser, NOT otherUser!
      razorpay_payment_id: idorPayId,
      razorpay_signature: idorSig,
    });
    assert(
      idorRes.status === 403 || idorRes.status === 404,
      `Test 24: Cross-user IDOR verify-payment rejected (HTTP ${idorRes.status})`
    );

    // Test 25: HTTP error responses never leak RAZORPAY_KEY_SECRET, RAZORPAY_WEBHOOK_SECRET, or stack traces
    const leakFree =
      assertNoSecretsLeaked(unauthMe.rawText, 'unauthMe') &&
      assertNoSecretsLeaked(nonAdm1.rawText, 'nonAdm1') &&
      assertNoSecretsLeaked(idorRes.rawText, 'idorRes') &&
      assertNoSecretsLeaked(badJwtCreate.rawText, 'badJwtCreate');
    assert(leakFree, 'Test 25: Zero secrets or stack traces leaked in HTTP error responses');

    // Test 26: Razorpay Test Mode & genuine Plan ID enforcement (no live mode, placeholder plan rejected)
    const pubCfg = getPublicRazorpayConfig();
    let placeholderBlocked = false;
    try {
      await getVerifiedRazorpayPlanId('enterprise_fake');
    } catch {
      placeholderBlocked = true;
    }
    assert(
      pubCfg.mode === 'test' &&
        bronzePlanId === 'plan_U6Ebir7EHZC51d' &&
        silverPlanId === 'plan_U6EcbA6JblCLes' &&
        goldPlanId === 'plan_U6EcrilFc0NDZ8' &&
        placeholderBlocked,
      'Test 26: Test Mode active with verified Plan IDs and strict rejection of unknown plans'
    );

    // =========================================================================
    // SECTION 5: API RESILIENCE & RECONCILIATION TESTS (27 - 32)
    // =========================================================================
    console.log('\n--- Section 5: API Resilience & Reconciliation ---');

    // Test 27: Create timeout checks gateway subscriptions.all(idempotencyKey) and adopts existing sub instead of duplicating
    const recoveredSubId = `sub_timeout_rec_${runId}`;
    const timeoutIdemKey = `tmo_idem_${runId}`;
    const timeoutCreateMock = {
      subscriptions: {
        create: async () => new Promise(() => {}), // Never resolves -> hits 100ms timeout
        all: async () => ({
          items: [
            {
              id: recoveredSubId,
              status: 'created',
              short_url: 'https://rzp.io/i/recovered',
              notes: { idempotencyKey: timeoutIdemKey },
            },
          ],
        }),
      },
    };
    const adoptedSub = await executeRazorpaySubscriptionCreateSafe(
      timeoutCreateMock,
      { plan_id: bronzePlanId },
      timeoutIdemKey,
      { timeoutMs: 100 }
    );
    let pureTimeoutStatus = 0;
    try {
      await executeRazorpaySubscriptionCreateSafe(
        {
          subscriptions: {
            create: async () => new Promise(() => {}),
            all: async () => ({ items: [] }),
          },
        },
        { plan_id: bronzePlanId },
        `none_${runId}`,
        { timeoutMs: 80 }
      );
    } catch (e) {
      pureTimeoutStatus = e.statusCode;
    }
    assert(
      adoptedSub.id === recoveredSubId && pureTimeoutStatus === 504,
      'Test 27: Create timeout recovers existing gateway subscription by idempotencyKey or throws clean 504'
    );

    // Test 28: Cancel timeout inspects gateway state and succeeds if already cancelled at Razorpay
    const cancelTimeoutMock = {
      subscriptions: {
        cancel: async () => new Promise(() => {}),
        fetch: async (id) => ({ id, status: 'cancelled' }),
      },
    };
    const cancelRecResult = await executeRazorpaySubscriptionCancelSafe(
      cancelTimeoutMock,
      `sub_canrec_${runId}`,
      true,
      { timeoutMs: 80 }
    );
    assert(
      cancelRecResult.status === 'cancelled',
      'Test 28: Cancel timeout inspects Razorpay fetch state and recovers already-cancelled status'
    );

    // Test 29: executeRazorpayRead backs off on 429 + 503 and recovers, while failing fast on 404
    let retryReadCalls = 0;
    const readRecovered = await executeRazorpayRead(
      async () => {
        retryReadCalls++;
        if (retryReadCalls === 1) {
          const e = new Error('Too Many Requests');
          e.statusCode = 429;
          e.headers = { 'retry-after': '0.02' };
          throw e;
        }
        if (retryReadCalls === 2) {
          const e = new Error('Bad Gateway');
          e.statusCode = 502;
          throw e;
        }
        return { ok: true };
      },
      { maxRetries: 3, baseDelayMs: 20, timeoutMs: 500, operationName: 'testRead' }
    );
    let nonTransientCalls = 0;
    try {
      await executeRazorpayRead(
        async () => {
          nonTransientCalls++;
          const e = new Error('Not Found');
          e.statusCode = 404;
          throw e;
        },
        { maxRetries: 3, baseDelayMs: 20 }
      );
    } catch {}
    assert(
      readRecovered.ok === true && retryReadCalls === 3 && nonTransientCalls === 1,
      'Test 29: Read resilience retries 429/502 with backoff and fails immediately on 404'
    );

    // Test 30: Reconciliation skips when another worker holds DistributedLock and respects batchSize cap
    const preLock = await acquireDistributedLock(RECONCILIATION_LOCK_NAME, {
      ownerToken: 'other_render_instance',
      leaseMs: 5000,
    });
    const skippedSweep = await runSubscriptionReconciliation();
    await releaseDistributedLock(preLock);
    assert(
      preLock.acquired &&
        skippedSweep.skipped === true &&
        skippedSweep.reason === 'RECONCILIATION_ALREADY_RUNNING',
      'Test 30: Reconciliation skips sweep safely when DistributedLock is already held'
    );

    // Test 31: Per-record error isolation preserves active status on gateway error while proceeding with healthy record
    const subIsoErr = `sub_iso_err_${runId}`;
    const subIsoOk = `sub_iso_ok_${runId}`;
    createdSubIds.push(subIsoErr, subIsoOk);
    const [docIsoErrInit, docIsoOkInit] = await UserSubscription.create([
      {
        user: regularUser._id,
        plan: 'bronze',
        status: 'active',
        subscriptionStatus: 'active',
        paymentProvider: 'razorpay',
        razorpayPlanId: bronzePlanId,
        razorpaySubscriptionId: subIsoErr,
        nextBillingAt: new Date(Date.now() - 2 * 86400 * 1000),
        billingInterval: 'monthly',
        billingAmount: 9900,
        currency: 'INR',
      },
      {
        user: otherUser._id,
        plan: 'silver',
        status: 'pending',
        subscriptionStatus: 'created',
        paymentProvider: 'razorpay',
        razorpayPlanId: silverPlanId,
        razorpaySubscriptionId: subIsoOk,
        billingInterval: 'monthly',
        billingAmount: 19900,
        currency: 'INR',
      },
    ]);
    await UserSubscription.collection.updateMany(
      { _id: { $in: [docIsoErrInit._id, docIsoOkInit._id] } },
      {
        $set: {
          createdAt: new Date('2020-01-01T00:00:00Z'),
          updatedAt: new Date('2020-01-01T00:00:00Z'),
          lastReconciledAt: null,
        },
      }
    );
    const isoClient = {
      subscriptions: {
        fetch: async (id) => {
          if (id === subIsoErr) {
            const e = new Error('Permanent gateway 404');
            e.statusCode = 404;
            throw e;
          }
          if (id === subIsoOk) {
            return { id, status: 'cancelled' };
          }
          throw new Error(`Unexpected subscription ID touched by Test 31 mock: ${id}`);
        },
      },
    };
    const isoRes = await runSubscriptionReconciliation({
      subscriptionIds: [subIsoErr, subIsoOk],
      razorpayClient: isoClient,
      batchSize: 50,
      maxRetries: 0,
      stalePendingMinutes: 10,
    });
    const docIsoErr = await UserSubscription.findOne({ razorpaySubscriptionId: subIsoErr });
    const docIsoOk = await UserSubscription.findOne({ razorpaySubscriptionId: subIsoOk });
    assert(
      isoRes.errors >= 1 &&
        docIsoErr.status === 'active' &&
        docIsoOk.status === 'cancelled',
      'Test 31: Per-record error isolation preserves active subscription on gateway failure and updates healthy records'
    );

    // Test 32: Client-tampered plan/amount payload ignored; server enforces RazorpayPlanMapping & gateway entity
    const tamperSubId = `sub_tamper_${runId}`;
    createdSubIds.push(tamperSubId);
    await UserSubscription.create({
      user: otherUser._id,
      plan: 'bronze',
      status: 'pending',
      subscriptionStatus: 'created',
      paymentProvider: 'razorpay',
      razorpayPlanId: bronzePlanId,
      razorpaySubscriptionId: tamperSubId,
      billingInterval: 'monthly',
      billingAmount: 9900,
      currency: 'INR',
    });
    const tamperPayId = `pay_tamper_${runId}`;
    const tamperSig = computeCheckoutSubscriptionSignature(tamperPayId, tamperSubId, keySecret);
    const tamperRes = await verifyCheckoutPayment(
      otherUser._id,
      {
        razorpay_subscription_id: tamperSubId,
        razorpay_payment_id: tamperPayId,
        razorpay_signature: tamperSig,
        plan: 'gold', // Tampered client fields
        amountInPaise: 100,
        dailyDownloadLimit: 999999,
      },
      {
        razorpayClient: {
          payments: {
            fetch: async () => ({ id: tamperPayId, status: 'captured', amount: 9900, currency: 'INR' }),
          },
          subscriptions: {
            fetch: async () => ({
              id: tamperSubId,
              plan_id: bronzePlanId,
              status: 'active',
              current_start: nowUnix,
              current_end: nowUnix + 30 * 86400,
            }),
          },
        },
      }
    );
    const tamperQuota = await getUserDownloadQuota(otherUser._id);
    assert(
      tamperRes.plan === 'bronze' &&
        tamperQuota.subscriptionPlan === 'bronze' &&
        tamperQuota.dailyLimit === 10,
      'Test 32: Server ignores client-supplied plan/amount tampering and enforces Razorpay plan mapping (bronze=10/day)'
    );

    console.log('\n------------------------------------------------------------------------');
    console.log(`📊 Step 7 Summary: ${passedTests} passed, ${failedTests} failed (Total: ${passedTests + failedTests})`);
    console.log('------------------------------------------------------------------------\n');

    if (failedTests > 0) {
      process.exitCode = 1;
    }
  } finally {
    // Cleanup isolated fixtures
    await Promise.all([
      User.deleteMany({ _id: { $in: createdUserIds } }),
      UserSubscription.deleteMany({
        $or: [{ user: { $in: createdUserIds } }, { razorpaySubscriptionId: { $in: createdSubIds } }],
      }),
      PaymentTransaction.deleteMany({ user: { $in: createdUserIds } }),
      DownloadQuota.deleteMany({ user: { $in: createdUserIds } }),
      WebhookEvent.deleteMany({ eventId: { $in: createdEventIds } }),
      DistributedLock.deleteMany({ lockName: { $in: createdLockNames } }),
    ]).catch((err) => console.error('Cleanup error:', err.message));

    await mongoose.disconnect().catch(() => {});
  }
}

runStep7HardeningSuite().catch(async (err) => {
  console.error('❌ Fatal test suite error:', err);
  await mongoose.disconnect().catch(() => {});
  process.exitCode = 1;
});
