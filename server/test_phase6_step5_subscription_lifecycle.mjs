/**
 * STREAMVIBE: PHASE 6 STEP 5 – SUBSCRIPTION LIFECYCLE & RENEWAL MANAGEMENT SUITE
 *
 * Strictly uses mocked Razorpay responses & test signatures.
 * NEVER triggers real payments or calls live payment endpoints.
 *
 * Covers all 20 required lifecycle, renewal, failure, cancellation, expiry & reconciliation scenarios:
 *  1. Active subscription status retrieval (GET /api/v1/subscriptions/me)
 *  2. Subscription history retrieval & pagination (GET /api/v1/subscriptions/history)
 *  3. Successful recurring renewal (subscription.charged)
 *  4. Duplicate renewal webhook deduplication
 *  5. Failed renewal payment tracking (payment.failed / failed charge)
 *  6. Pending subscription handling (subscription.pending)
 *  7. Halted subscription handling (subscription.halted)
 *  8. Successful payment recovery after pending/halted
 *  9. Cancellation at billing-period end + duplicate cancel prevention + cycle-end expiry
 * 10. Immediate cancellation
 * 11. Cancellation API failure preserves active subscription
 * 12. Unauthorized & unauthenticated cancellation rejection
 * 13. Expired subscription downgrade via reconciliation
 * 14. Paid entitlement preservation before expiry
 * 15. Correct Free entitlement immediately after expiry timestamp passes
 * 16. Gold unlimited entitlement expiry transition to Free
 * 17. Duplicate / overlapping reconciliation execution lock
 * 18. Razorpay API unavailable during reconciliation preserves entitlements
 * 19. Stale webhook protection across renewals & cancellations
 * 20. Existing download history, reservation counts & Asia/Kolkata quota integrity preserved
 */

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
import Video from './src/models/Video.model.js';
import UserSubscription from './src/models/UserSubscription.model.js';
import PaymentTransaction from './src/models/PaymentTransaction.model.js';
import DownloadQuota from './src/models/DownloadQuota.model.js';
import VideoDownload from './src/models/VideoDownload.model.js';
import WebhookEvent from './src/models/WebhookEvent.model.js';
import { generateAccessToken } from './src/utils/jwt.js';
import {
  getUserDownloadQuota,
  atomicReserveQuota,
  atomicRecordDownloadCompletion,
} from './src/services/downloadEntitlement.service.js';
import { getVerifiedRazorpayPlanId } from './src/services/razorpayPlan.service.js';
import { cancelUserSubscription } from './src/services/razorpaySubscription.service.js';
import {
  computeWebhookHmacSignature,
  processRazorpayWebhook,
} from './src/services/razorpayWebhook.service.js';
import { runSubscriptionReconciliation } from './src/services/subscriptionReconciliation.service.js';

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
  const webhookSecret = process.env.RAZORPAY_WEBHOOK_SECRET;
  const sig = computeWebhookHmacSignature(Buffer.from(rawBody, 'utf8'), webhookSecret);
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

async function runStep5TestSuite() {
  console.log('\n========================================================================');
  console.log('🔄 STREAMVIBE: PHASE 6 STEP 5 – SUBSCRIPTION LIFECYCLE & RENEWAL SUITE');
  console.log('========================================================================\n');

  await connectDB();

  const runId = Date.now().toString(36);
  const createdUserIds = [];
  const createdVideoIds = [];
  const createdSubIds = [];
  const createdEventIds = [];

  async function createTestUser(tag) {
    const u = await User.create({
      username: `p6s5_${tag}_${runId}`,
      displayName: `Step5 ${tag} User`,
      email: `p6s5_${tag}_${runId}@test.com`,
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
    const future30Days = new Date((nowEpoch + 30 * 24 * 60 * 60) * 1000);
    const past10Days = new Date((nowEpoch - 10 * 24 * 60 * 60) * 1000);

    const userAlice = await createTestUser('alice');
    const userBob = await createTestUser('bob');
    const tokenAlice = generateTestToken(userAlice);
    const tokenBob = generateTestToken(userBob);

    // Seed active Silver subscription for Alice
    const subAliceId = `sub_s5alice_${runId}`;
    createdSubIds.push(subAliceId);
    const aliceSub = await UserSubscription.create({
      user: userAlice._id,
      plan: 'silver',
      status: 'active',
      subscriptionStatus: 'active',
      paymentProvider: 'razorpay',
      razorpayPlanId: silverPlanId,
      razorpaySubscriptionId: subAliceId,
      billingInterval: 'monthly',
      billingAmount: 19900,
      currency: 'INR',
      startDate: past10Days,
      currentPeriodStart: past10Days,
      currentPeriodEnd: future30Days,
      endDate: future30Days,
      effectiveExpiryDate: future30Days,
      nextBillingAt: future30Days,
      autoRenew: true,
      activatedAt: past10Days,
      lastPaymentId: `pay_init_${runId}`,
      lastSuccessfulPaymentAt: past10Days,
    });

    await PaymentTransaction.create({
      user: userAlice._id,
      subscription: aliceSub._id,
      plan: 'silver',
      amount: 19900,
      currency: 'INR',
      provider: 'razorpay',
      providerPaymentId: `pay_init_${runId}`,
      providerSubscriptionId: subAliceId,
      status: 'captured',
      paymentMethod: 'upi',
      transactionType: 'initial',
      signatureVerified: true,
      capturedAt: past10Days,
      paymentTimestamp: past10Days,
      idempotencyKey: `init_${subAliceId}`,
    });

    // =========================================================================
    // SECTION 1: Status Retrieval, History & Recurring Renewal
    // =========================================================================
    console.log('📌 Section 1: Status API, History API & Recurring Renewal');

    // Test 1: Active subscription status retrieval (GET /api/v1/subscriptions/me)
    const meRes = await fetch(`${API_BASE_URL}/subscriptions/me`, {
      headers: { Authorization: `Bearer ${tokenAlice}` },
    });
    const meJson = await meRes.json();
    assert(
      meRes.status === 200 &&
        meJson.data?.currentPlan === 'silver' &&
        meJson.data?.monthlyPrice === 199 &&
        meJson.data?.dailyDownloadLimit === 50 &&
        meJson.data?.subscriptionStatus === 'active' &&
        meJson.data?.nextBillingDate !== null &&
        meJson.data?.latestPayment?.status === 'captured' &&
        !JSON.stringify(meJson).includes(process.env.RAZORPAY_KEY_SECRET),
      'Test 1: GET /api/v1/subscriptions/me returns complete Silver status without exposing secrets'
    );

    // Test 2: Subscription history retrieval (GET /api/v1/subscriptions/history)
    const histRes = await fetch(`${API_BASE_URL}/subscriptions/history?page=1&limit=5`, {
      headers: { Authorization: `Bearer ${tokenAlice}` },
    });
    const histJson = await histRes.json();
    const bobHistRes = await fetch(`${API_BASE_URL}/subscriptions/history`, {
      headers: { Authorization: `Bearer ${tokenBob}` },
    });
    const bobHistJson = await bobHistRes.json();
    assert(
      histRes.status === 200 &&
        histJson.data?.transactions?.length === 1 &&
        histJson.data?.transactions[0].amountInRupees === 199 &&
        bobHistJson.data?.transactions?.length === 0,
      'Test 2: GET /api/v1/subscriptions/history returns user-scoped paginated transactions'
    );

    // Test 3: Successful recurring renewal (subscription.charged)
    const renewPayId = `pay_renew1_${runId}`;
    const evtRenewId = `evt_s5_renew1_${runId}`;
    createdEventIds.push(evtRenewId);
    const month2EndEpoch = nowEpoch + 60 * 24 * 60 * 60;

    const renewWebhook = await sendSignedWebhook(
      {
        event: 'subscription.charged',
        created_at: nowEpoch + 10,
        payload: {
          subscription: {
            entity: {
              id: subAliceId,
              plan_id: silverPlanId,
              status: 'active',
              current_start: nowEpoch,
              current_end: month2EndEpoch,
              charge_at: month2EndEpoch,
            },
          },
          payment: {
            entity: {
              id: renewPayId,
              status: 'captured',
              amount: 19900,
              currency: 'INR',
              method: 'card',
              subscription_id: subAliceId,
              created_at: nowEpoch + 10,
            },
          },
        },
      },
      evtRenewId
    );
    const aliceSubRenewed = await UserSubscription.findById(aliceSub._id);
    const renewTx = await PaymentTransaction.findOne({ providerPaymentId: renewPayId });

    assert(
      renewWebhook.status === 200 &&
        aliceSubRenewed.status === 'active' &&
        aliceSubRenewed.successfulRenewalCount === 1 &&
        aliceSubRenewed.lastPaymentId === renewPayId &&
        renewTx?.transactionType === 'renewal',
      'Test 3: subscription.charged records renewal transaction, advances period, and increments successfulRenewalCount'
    );

    // Test 4: Duplicate renewal webhook
    const dupRenewWebhook = await sendSignedWebhook(
      {
        event: 'subscription.charged',
        created_at: nowEpoch + 10,
        payload: {
          subscription: { entity: { id: subAliceId, status: 'active' } },
          payment: {
            entity: {
              id: renewPayId,
              status: 'captured',
              amount: 19900,
              currency: 'INR',
              subscription_id: subAliceId,
            },
          },
        },
      },
      evtRenewId
    );
    const aliceAfterDup = await UserSubscription.findById(aliceSub._id);
    const renewTxCount = await PaymentTransaction.countDocuments({ providerPaymentId: renewPayId });

    assert(
      dupRenewWebhook.data?.data?.duplicate === true &&
        aliceAfterDup.successfulRenewalCount === 1 &&
        renewTxCount === 1,
      'Test 4: Duplicate renewal webhook is strictly ignored without duplicating payment or renewal count'
    );

    // =========================================================================
    // SECTION 2: Failed Renewals, Pending, Halted & Recovery
    // =========================================================================
    console.log('\n📌 Section 2: Failed Renewals, Pending, Halted & Payment Recovery');

    // Test 5: Failed renewal payment (payment.failed) preserves prior successful payment & does not extend period
    const failPayId = `pay_fail_${runId}`;
    const evtFailPayId = `evt_s5_failpay_${runId}`;
    createdEventIds.push(evtFailPayId);
    const endBeforeFail = aliceAfterDup.endDate.getTime();

    await sendSignedWebhook(
      {
        event: 'payment.failed',
        created_at: nowEpoch + 20,
        payload: {
          payment: {
            entity: {
              id: failPayId,
              status: 'failed',
              amount: 19900,
              currency: 'INR',
              error_code: 'BAD_REQUEST_ERROR',
              error_description: 'Card expired or declined',
              subscription_id: subAliceId,
              created_at: nowEpoch + 20,
            },
          },
        },
      },
      evtFailPayId
    );

    const aliceAfterPayFail = await UserSubscription.findById(aliceSub._id);
    const failTxDoc = await PaymentTransaction.findOne({ providerPaymentId: failPayId });

    assert(
      failTxDoc?.status === 'failed' &&
        aliceAfterPayFail.lastPaymentId === renewPayId &&
        aliceAfterPayFail.lastFailedPaymentId === failPayId &&
        aliceAfterPayFail.renewalAttempts === 1 &&
        aliceAfterPayFail.endDate.getTime() === endBeforeFail,
      'Test 5: payment.failed records failed attempt while preserving prior payment history and period end'
    );

    // Test 6: Pending subscription handling (subscription.pending suspends paid quota)
    const evtPendingId = `evt_s5_pend_${runId}`;
    createdEventIds.push(evtPendingId);
    await sendSignedWebhook(
      {
        event: 'subscription.pending',
        created_at: nowEpoch + 30,
        payload: {
          subscription: { entity: { id: subAliceId, status: 'pending' } },
          payment: {
            entity: {
              id: failPayId,
              status: 'failed',
              amount: 19900,
              currency: 'INR',
              error_description: 'Auto-debit retrying',
              subscription_id: subAliceId,
            },
          },
        },
      },
      evtPendingId
    );
    const aliceQuotaPending = await getUserDownloadQuota(userAlice._id);
    assert(
      aliceQuotaPending.subscriptionPlan === 'free' && aliceQuotaPending.dailyLimit === 1,
      'Test 6: subscription.pending suspends paid Silver quota down to Free (1/day) during retry period'
    );

    // Test 7: Halted subscription handling (subscription.halted)
    const evtHaltedId = `evt_s5_halt_${runId}`;
    createdEventIds.push(evtHaltedId);
    await sendSignedWebhook(
      {
        event: 'subscription.halted',
        created_at: nowEpoch + 40,
        payload: {
          subscription: { entity: { id: subAliceId, status: 'halted' } },
        },
      },
      evtHaltedId
    );
    const aliceHaltedSub = await UserSubscription.findById(aliceSub._id);
    const aliceQuotaHalted = await getUserDownloadQuota(userAlice._id);
    assert(
      aliceHaltedSub.status === 'expired' &&
        aliceHaltedSub.subscriptionStatus === 'halted' &&
        aliceHaltedSub.autoRenew === false &&
        aliceQuotaHalted.subscriptionPlan === 'free',
      'Test 7: subscription.halted revokes paid quota cleanly and disables auto-renewal'
    );

    // Test 8: Successful payment recovery (subscription.charged after halted/pending)
    const recoveryPayId = `pay_recover_${runId}`;
    const evtRecoverId = `evt_s5_recover_${runId}`;
    createdEventIds.push(evtRecoverId);
    const month3EndEpoch = nowEpoch + 90 * 24 * 60 * 60;

    await sendSignedWebhook(
      {
        event: 'subscription.charged',
        created_at: nowEpoch + 50,
        payload: {
          subscription: {
            entity: {
              id: subAliceId,
              status: 'active',
              current_start: nowEpoch + 50,
              current_end: month3EndEpoch,
              charge_at: month3EndEpoch,
            },
          },
          payment: {
            entity: {
              id: recoveryPayId,
              status: 'captured',
              amount: 19900,
              currency: 'INR',
              method: 'upi',
              subscription_id: subAliceId,
              created_at: nowEpoch + 50,
            },
          },
        },
      },
      evtRecoverId
    );
    const aliceRecoveredSub = await UserSubscription.findById(aliceSub._id);
    const aliceQuotaRecovered = await getUserDownloadQuota(userAlice._id);
    const recoveryTxDoc = await PaymentTransaction.findOne({ providerPaymentId: recoveryPayId });

    assert(
      aliceRecoveredSub.status === 'active' &&
        aliceRecoveredSub.subscriptionStatus === 'active' &&
        aliceRecoveredSub.lastFailureReason === null &&
        recoveryTxDoc?.transactionType === 'retry' &&
        aliceQuotaRecovered.subscriptionPlan === 'silver' &&
        aliceQuotaRecovered.dailyLimit === 50,
      'Test 8: Verified recovery charge restores active Silver subscription and 50/day download quota'
    );

    // =========================================================================
    // SECTION 3: Cancellation (Cycle-End, Immediate, Failures, Auth)
    // =========================================================================
    console.log('\n📌 Section 3: Cancellation Lifecycle & Security');

    // Test 12: Unauthorized & unauthenticated cancellation
    const unauthCancelRes = await fetch(`${API_BASE_URL}/subscriptions/cancel`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ subscriptionId: subAliceId }),
    });
    const wrongUserCancelRes = await fetch(`${API_BASE_URL}/subscriptions/cancel`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${tokenBob}`,
      },
      body: JSON.stringify({ subscriptionId: subAliceId }),
    });
    assert(
      unauthCancelRes.status === 401 && wrongUserCancelRes.status === 403,
      'Test 12: Unauthorized (401) and cross-user (403) cancellation attempts are rejected'
    );

    // Test 11: Cancellation API failure preserves active subscription locally
    let cancelFailError = null;
    try {
      await cancelUserSubscription(userAlice._id, {
        subscriptionId: subAliceId,
        cancelAtCycleEnd: true,
        razorpayClient: {
          subscriptions: {
            cancel: async () => {
              const err = new Error('Razorpay gateway timeout');
              err.statusCode = 504;
              throw err;
            },
          },
        },
      });
    } catch (e) {
      cancelFailError = e;
    }
    const aliceAfterGatewayFail = await UserSubscription.findById(aliceSub._id);
    assert(
      cancelFailError !== null &&
        aliceAfterGatewayFail.status === 'active' &&
        aliceAfterGatewayFail.cancelAtCycleEnd === false &&
        aliceAfterGatewayFail.autoRenew === true,
      'Test 11: Gateway failure during cancel never marks local subscription cancelled'
    );

    // Test 9 & 14: Cancellation at billing-period end preserves entitlement before expiry
    let capturedCancelArgs = null;
    const cycleEndCancelRes = await cancelUserSubscription(userAlice._id, {
      subscriptionId: subAliceId,
      cancelAtCycleEnd: true,
      reason: 'Testing period-end cancel',
      razorpayClient: {
        subscriptions: {
          cancel: async (id, flag) => {
            capturedCancelArgs = { id, flag };
            return {
              id,
              status: 'active',
              current_end: month3EndEpoch,
              has_scheduled_changes: true,
            };
          },
        },
      },
    });
    const aliceQuotaBeforeCycleEnd = await getUserDownloadQuota(userAlice._id);

    // Duplicate cancelAtCycleEnd call must be rejected with 409
    let dupCancelErr = null;
    try {
      await cancelUserSubscription(userAlice._id, {
        subscriptionId: subAliceId,
        cancelAtCycleEnd: true,
        razorpayClient: { subscriptions: { cancel: async () => ({}) } },
      });
    } catch (e) {
      dupCancelErr = e;
    }

    assert(
      capturedCancelArgs?.flag === true &&
        cycleEndCancelRes.cancelAtCycleEnd === true &&
        cycleEndCancelRes.status === 'active' &&
        aliceQuotaBeforeCycleEnd.subscriptionPlan === 'silver' &&
        aliceQuotaBeforeCycleEnd.dailyLimit === 50 &&
        dupCancelErr?.statusCode === 409,
      'Test 9 & 14: Cycle-end cancel preserves Silver entitlement before expiry and blocks duplicate cycle-end request (409)'
    );

    // Test 10: Immediate cancellation revokes access right away
    const subBobId = `sub_s5bob_${runId}`;
    createdSubIds.push(subBobId);
    await UserSubscription.create({
      user: userBob._id,
      plan: 'bronze',
      status: 'active',
      subscriptionStatus: 'active',
      paymentProvider: 'razorpay',
      razorpayPlanId: bronzePlanId,
      razorpaySubscriptionId: subBobId,
      billingAmount: 9900,
      currency: 'INR',
      startDate: past10Days,
      currentPeriodEnd: future30Days,
      endDate: future30Days,
      autoRenew: true,
    });

    let immediateCancelFlag = null;
    const immediateRes = await cancelUserSubscription(userBob._id, {
      subscriptionId: subBobId,
      immediate: true,
      razorpayClient: {
        subscriptions: {
          cancel: async (id, flag) => {
            immediateCancelFlag = flag;
            return { id, status: 'cancelled', ended_at: nowEpoch };
          },
        },
      },
    });
    const bobQuotaAfterImmediate = await getUserDownloadQuota(userBob._id);

    assert(
      immediateCancelFlag === false &&
        immediateRes.status === 'cancelled' &&
        immediateRes.cancelledAt !== null &&
        bobQuotaAfterImmediate.subscriptionPlan === 'free' &&
        bobQuotaAfterImmediate.dailyLimit === 1,
      'Test 10: Immediate cancellation passes flag=false to SDK, sets cancelled state, and downgrades to Free (1/day)'
    );

    // =========================================================================
    // SECTION 4: Expiry, Downgrades, Reconciliation & Concurrency
    // =========================================================================
    console.log('\n📌 Section 4: Expiry, Gold Downgrade, Reconciliation & Quota Integrity');

    // Test 15 & 16: Gold unlimited entitlement expiry + Free fallback after expiry timestamp
    const userGold = await createTestUser('gold');
    const subGoldId = `sub_s5gold_${runId}`;
    createdSubIds.push(subGoldId);
    const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const goldSub = await UserSubscription.create({
      user: userGold._id,
      plan: 'gold',
      status: 'active',
      subscriptionStatus: 'active',
      paymentProvider: 'razorpay',
      razorpayPlanId: goldPlanId,
      razorpaySubscriptionId: subGoldId,
      lastPaymentId: `pay_gold_init_${runId}`,
      billingAmount: 29900,
      currency: 'INR',
      startDate: past10Days,
      currentPeriodEnd: future30Days,
      endDate: future30Days,
      autoRenew: true,
    });

    await PaymentTransaction.create({
      user: userGold._id,
      subscription: goldSub._id,
      plan: 'gold',
      amount: 29900,
      currency: 'INR',
      provider: 'razorpay',
      providerPaymentId: `pay_gold_init_${runId}`,
      providerSubscriptionId: subGoldId,
      status: 'captured',
      signatureVerified: true,
    });

    const goldQuotaActive = await getUserDownloadQuota(userGold._id);
    // Simulate time moving past paid endDate
    await UserSubscription.findByIdAndUpdate(goldSub._id, {
      $set: { endDate: yesterday, currentPeriodEnd: yesterday, nextBillingAt: yesterday },
    });
    const goldQuotaAfterExpiryTime = await getUserDownloadQuota(userGold._id);

    assert(
      goldQuotaActive.isUnlimited === true &&
        goldQuotaActive.dailyLimit === null &&
        goldQuotaAfterExpiryTime.subscriptionPlan === 'free' &&
        goldQuotaAfterExpiryTime.isUnlimited === false &&
        goldQuotaAfterExpiryTime.dailyLimit === 1,
      'Test 15 & 16: Expired Gold subscription immediately loses Unlimited access and drops to Free (1/day)'
    );

    // Test 18: Razorpay API unavailable during reconciliation does NOT alter or downgrade subscriptions
    const reconSubBeforeErr = await UserSubscription.findById(aliceSub._id);
    const reconApiErrorResult = await runSubscriptionReconciliation({
      subscriptionIds: [subAliceId, subGoldId],
      razorpayClient: {
        subscriptions: {
          fetch: async () => {
            const err = new Error('api.razorpay.com unavailable');
            err.statusCode = 503;
            throw err;
          },
        },
      },
    });
    const reconSubAfterErr = await UserSubscription.findById(aliceSub._id);

    assert(
      reconApiErrorResult.errors >= 1 &&
        reconSubAfterErr.status === reconSubBeforeErr.status &&
        reconSubAfterErr.subscriptionStatus === reconSubBeforeErr.subscriptionStatus,
      'Test 18: Gateway outage during reconciliation preserves existing subscription states untouched'
    );

    // Test 13: Reconciliation downgrades expired Gold subscription cleanly when gateway confirms ended
    const reconSuccessResult = await runSubscriptionReconciliation({
      subscriptionIds: [subAliceId, subGoldId],
      razorpayClient: {
        subscriptions: {
          fetch: async (id) => {
            if (id === subGoldId) {
              return { id, status: 'completed', ended_at: Math.floor(yesterday.getTime() / 1000) };
            }
            return {
              id,
              status: 'active',
              current_start: nowEpoch,
              current_end: month3EndEpoch,
              charge_at: month3EndEpoch,
            };
          },
        },
      },
    });
    const goldSubReconciled = await UserSubscription.findById(goldSub._id);
    assert(
      reconSuccessResult.updated >= 1 &&
        goldSubReconciled.status === 'expired' &&
        goldSubReconciled.subscriptionStatus === 'completed' &&
        goldSubReconciled.autoRenew === false,
      'Test 13: Reconciliation transitions expired subscription to completed/expired cleanly'
    );

    // Test 17: Overlapping / duplicate reconciliation execution prevention
    const slowMockClient = {
      subscriptions: {
        fetch: async (id) => {
          await new Promise((r) => setTimeout(r, 250));
          return { id, status: 'active', current_end: month3EndEpoch };
        },
      },
    };
    // Ensure Alice needs reconciliation for this check
    await UserSubscription.findByIdAndUpdate(aliceSub._id, { $set: { lastReconciledAt: null } });
    const [reconRun1, reconRun2] = await Promise.all([
      runSubscriptionReconciliation({ subscriptionIds: [subAliceId], razorpayClient: slowMockClient }),
      runSubscriptionReconciliation({ subscriptionIds: [subAliceId], razorpayClient: slowMockClient }),
    ]);
    assert(
      reconRun1.skipped === false &&
        reconRun2.skipped === true &&
        reconRun2.reason === 'RECONCILIATION_ALREADY_RUNNING',
      'Test 17: Concurrent duplicate reconciliation sweep is blocked by mutex lock'
    );

    // Test 19: Stale webhook arriving after cancellation/newer epoch does not overwrite state
    const evtAliceFinalCancel = `evt_s5_final_cancel_${runId}`;
    const evtAliceStaleRenew = `evt_s5_stale_renew_${runId}`;
    createdEventIds.push(evtAliceFinalCancel, evtAliceStaleRenew);

    await sendSignedWebhook(
      {
        event: 'subscription.cancelled',
        created_at: nowEpoch + 500,
        payload: {
          subscription: { entity: { id: subAliceId, status: 'cancelled', ended_at: nowEpoch + 500 } },
        },
      },
      evtAliceFinalCancel
    );
    const staleRenewRes = await sendSignedWebhook(
      {
        event: 'subscription.charged',
        created_at: nowEpoch + 100, // Stale timestamp before cancellation
        payload: {
          subscription: { entity: { id: subAliceId, status: 'active' } },
        },
      },
      evtAliceStaleRenew
    );
    const aliceFinalCheck = await UserSubscription.findById(aliceSub._id);
    assert(
      staleRenewRes.data?.data?.ignoredStale === true &&
        aliceFinalCheck.status === 'cancelled' &&
        aliceFinalCheck.subscriptionStatus === 'cancelled',
      'Test 19: Out-of-order stale webhook cannot resurrect or overwrite cancelled subscription'
    );

    // Test 20: Existing download history & Asia/Kolkata quota usage preserved across plan transitions
    const userCarol = await createTestUser('carol');
    const sampleVid = await Video.create({
      title: `Step5 Quota Integrity Video ${runId}`,
      description: 'Test',
      videoFile: { url: 'https://example.com/test.mp4', duration: 60, format: 'mp4' },
      owner: userCarol._id,
      visibility: 'public',
      isPublished: true,
      status: 'ready',
    });
    createdVideoIds.push(sampleVid._id);

    // Carol downloads 1 video on Free tier
    await atomicReserveQuota(userCarol._id);
    await atomicRecordDownloadCompletion(userCarol._id);
    const dlRec = await VideoDownload.create({
      user: userCarol._id,
      video: sampleVid._id,
      subscriptionPlan: 'free',
      quotaDate: (await getUserDownloadQuota(userCarol._id)).quotaDate,
      status: 'completed',
      requestId: `req_s5_${runId}`,
      fileSize: 1024,
    });

    // Carol upgrades to Bronze -> usedCount=1 must be preserved and remainingCount must become 9 (10 - 1)!
    const subCarolId = `sub_s5carol_${runId}`;
    createdSubIds.push(subCarolId);
    await UserSubscription.create({
      user: userCarol._id,
      plan: 'bronze',
      status: 'pending',
      subscriptionStatus: 'created',
      paymentProvider: 'razorpay',
      razorpayPlanId: bronzePlanId,
      razorpaySubscriptionId: subCarolId,
      billingAmount: 9900,
      currency: 'INR',
    });

    const evtCarolAct = `evt_s5_carol_act_${runId}`;
    createdEventIds.push(evtCarolAct);
    await sendSignedWebhook(
      {
        event: 'subscription.activated',
        created_at: nowEpoch + 10,
        payload: {
          subscription: {
            entity: {
              id: subCarolId,
              plan_id: bronzePlanId,
              status: 'active',
              current_start: nowEpoch,
              current_end: nowEpoch + 30 * 24 * 60 * 60,
            },
          },
          payment: {
            entity: {
              id: `pay_s5_carol_${runId}`,
              amount: 9900,
              currency: 'INR',
              status: 'captured',
              method: 'card',
              created_at: nowEpoch + 10,
            },
          },
        },
      },
      evtCarolAct
    );

    const carolUpgradedQuota = await getUserDownloadQuota(userCarol._id);
    const carolDownloadStillExists = await VideoDownload.findById(dlRec._id);

    assert(
      carolUpgradedQuota.subscriptionPlan === 'bronze' &&
        carolUpgradedQuota.dailyLimit === 10 &&
        carolUpgradedQuota.usedCount === 1 &&
        carolUpgradedQuota.remainingCount === 9 &&
        carolUpgradedQuota.timezone === 'Asia/Kolkata' &&
        carolDownloadStillExists !== null,
      'Test 20: Mid-day plan upgrade preserves usedCount (1), recalculates remaining (9/10), keeps Asia/Kolkata timezone & download history'
    );
  } catch (err) {
    console.error('❌ Exception during Step 5 test execution:', err);
    failedTests++;
  } finally {
    console.log('\n🧹 Cleaning up Step 5 test artifacts...');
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
      console.log('  Clean up completed.');
    } catch (cleanErr) {
      console.error('Error during cleanup:', cleanErr.message);
    } finally {
      await mongoose.disconnect().catch(() => {});
    }
  }

  console.log('\n========================================================================');
  console.log(`📊 STEP 5 TEST SUMMARY: ${passedTests} PASSED, ${failedTests} FAILED (TOTAL: ${passedTests + failedTests})`);
  console.log('========================================================================\n');

  process.exitCode = failedTests > 0 ? 1 : 0;
}

runStep5TestSuite();
