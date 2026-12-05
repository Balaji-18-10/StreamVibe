/**
 * STREAMVIBE: PHASE 6 – CRITICAL RECONCILIATION & ENTITLEMENT SECURITY FIX SUITE
 *
 * Regression coverage for:
 *  1. Gateway 'created' + local 'active' + no payment ID (User#1 mismatch pattern) -> NEVER grants paid quota
 *  2. Local 'active' + 'authenticated' subscriptionStatus -> NEVER grants paid quota
 *  3. Local 'active' + paymentId WITHOUT captured PaymentTransaction -> NEVER grants paid quota
 *  4. Unpaid/invalid active drift subscription does NOT permanently block legitimate new checkout (no false 409)
 *  5. Reconciliation detects & safely reverts local-active vs gateway-created/authenticated (paid_count=0)
 *     while preserving existing PaymentTransaction history and audit metadata
 *  6. Reconciliation rejects gateway-active with paid_count=0 & no captured tx (holds in pending)
 *  7. Captured payment + verified gateway activation DOES grant Bronze (10/day), Silver (50/day), Gold (Unlimited/null)
 *     AND accurately blocks duplicate checkout (409 Conflict)
 *  8. Free tier fallback and GET /subscriptions/me UI summary guard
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
import User from './src/models/User.model.js';
import UserSubscription from './src/models/UserSubscription.model.js';
import PaymentTransaction from './src/models/PaymentTransaction.model.js';
import DownloadQuota from './src/models/DownloadQuota.model.js';
import { generateAccessToken } from './src/utils/jwt.js';
import { getVerifiedRazorpayPlanId } from './src/services/razorpayPlan.service.js';
import {
  getEffectiveUserSubscription,
  getUserDownloadQuota,
  getUserDownloadEntitlement,
} from './src/services/downloadEntitlement.service.js';
import { createRazorpaySubscription } from './src/services/razorpaySubscription.service.js';
import {
  computeCheckoutSubscriptionSignature,
  verifyCheckoutPayment,
  getUserSubscriptionSummary,
} from './src/services/razorpayVerification.service.js';
import { runSubscriptionReconciliation } from './src/services/subscriptionReconciliation.service.js';

const API_BASE_URL = process.env.API_BASE_URL || 'http://localhost:5000/api/v1';

let passed = 0;
let failed = 0;

function assert(condition, msg, details = '') {
  if (condition) {
    console.log(`  ✅ [PASS] ${msg}`);
    passed++;
  } else {
    console.error(`  ❌ [FAIL] ${msg}${details ? ' — ' + details : ''}`);
    failed++;
  }
}

async function runSuite() {
  console.log('\n================================================================================');
  console.log('🔒 STREAMVIBE: CRITICAL RECONCILIATION & ENTITLEMENT SECURITY FIX SUITE');
  console.log('================================================================================\n');

  await connectDB();
  const runId = `fix_${Date.now().toString(36)}_${crypto.randomBytes(2).toString('hex')}`;
  const keySecret = process.env.RAZORPAY_KEY_SECRET;

  const userIds = [];
  const subIds = [];

  try {
    const [bronzePlanId, silverPlanId, goldPlanId] = await Promise.all([
      getVerifiedRazorpayPlanId('bronze'),
      getVerifiedRazorpayPlanId('silver'),
      getVerifiedRazorpayPlanId('gold'),
    ]);

    const makeUser = async (tag) => {
      const u = await User.create({
        username: `${tag}_${runId}`,
        displayName: `SecFix ${tag}`,
        email: `${tag}_${runId}@streamvibe.test`,
        password: 'TestPassword123!',
        role: 'user',
      });
      userIds.push(u._id);
      return u;
    };

    const now = new Date();
    const future30 = new Date(Date.now() + 30 * 86400 * 1000);

    // -------------------------------------------------------------------------
    // TEST 1: Local active + gateway created + no payment ID (User#1 pattern) -> Free 1/day
    // -------------------------------------------------------------------------
    const userDrift = await makeUser('drift');
    const driftSubId = `sub_drift_${runId}`;
    subIds.push(driftSubId);
    const driftSub = await UserSubscription.create({
      user: userDrift._id,
      plan: 'silver',
      status: 'active',
      subscriptionStatus: 'active',
      paymentProvider: 'razorpay',
      razorpayPlanId: silverPlanId,
      razorpaySubscriptionId: driftSubId,
      billingAmount: 19900,
      currency: 'INR',
      startDate: now,
      endDate: future30,
      activatedAt: now,
      lastPaymentId: null,
      paymentId: null,
    });
    const driftTx = await PaymentTransaction.create({
      user: userDrift._id,
      subscription: driftSub._id,
      plan: 'silver',
      amount: 19900,
      currency: 'INR',
      provider: 'razorpay',
      providerSubscriptionId: driftSubId,
      status: 'created',
      signatureVerified: false,
    });

    const driftEff = await getEffectiveUserSubscription(userDrift._id);
    const driftQuota = await getUserDownloadQuota(userDrift._id);
    const driftSummary = await getUserSubscriptionSummary(userDrift._id);
    assert(
      driftEff.plan === 'free' &&
        driftEff.isPaid === false &&
        driftQuota.subscriptionPlan === 'free' &&
        driftQuota.dailyLimit === 1 &&
        driftSummary.currentPlan === 'free' &&
        driftSummary.activeSubscription === null &&
        driftSummary.internalStatus === 'pending',
      'Test 1: Unpaid local active Silver subscription without payment ID strictly yields Free (1/day) across entitlement, quota, and summary UI'
    );

    // -------------------------------------------------------------------------
    // TEST 2: Local active + authenticated subStatus -> rejected for paid quota
    // -------------------------------------------------------------------------
    const userAuthOnly = await makeUser('authonly');
    const authSubId = `sub_authonly_${runId}`;
    subIds.push(authSubId);
    const authSub = await UserSubscription.create({
      user: userAuthOnly._id,
      plan: 'gold',
      status: 'active',
      subscriptionStatus: 'authenticated',
      paymentProvider: 'razorpay',
      razorpayPlanId: goldPlanId,
      razorpaySubscriptionId: authSubId,
      billingAmount: 29900,
      startDate: now,
      endDate: future30,
      lastPaymentId: `pay_auth_${runId}`,
    });
    await PaymentTransaction.create({
      user: userAuthOnly._id,
      subscription: authSub._id,
      plan: 'gold',
      amount: 29900,
      currency: 'INR',
      provider: 'razorpay',
      providerPaymentId: `pay_auth_${runId}`,
      providerSubscriptionId: authSubId,
      status: 'authorized',
    });
    const authQuota = await getUserDownloadQuota(userAuthOnly._id);
    assert(
      authQuota.subscriptionPlan === 'free' && authQuota.dailyLimit === 1 && authQuota.isUnlimited === false,
      'Test 2: Razorpay subscription in authenticated/authorized (uncaptured) state never grants Gold unlimited quota'
    );

    // -------------------------------------------------------------------------
    // TEST 3: Local active + fabricated lastPaymentId WITHOUT captured PaymentTransaction -> rejected
    // -------------------------------------------------------------------------
    const userNoTx = await makeUser('notx');
    const noTxSubId = `sub_notx_${runId}`;
    subIds.push(noTxSubId);
    await UserSubscription.create({
      user: userNoTx._id,
      plan: 'bronze',
      status: 'active',
      subscriptionStatus: 'active',
      paymentProvider: 'razorpay',
      razorpayPlanId: bronzePlanId,
      razorpaySubscriptionId: noTxSubId,
      billingAmount: 9900,
      startDate: now,
      endDate: future30,
      lastPaymentId: `pay_fake_${runId}`,
    });
    const noTxQuota = await getUserDownloadQuota(userNoTx._id);
    assert(
      noTxQuota.subscriptionPlan === 'free' && noTxQuota.dailyLimit === 1,
      'Test 3: Local active subscription with payment ID string but no captured PaymentTransaction is rejected (Free 1/day)'
    );

    // -------------------------------------------------------------------------
    // TEST 4: Unpaid active drift does NOT block legitimate new checkout (no 409)
    // -------------------------------------------------------------------------
    const replacementSubId = `sub_newlegit_${runId}`;
    subIds.push(replacementSubId);
    const legitCreate = await createRazorpaySubscription(userDrift._id, 'silver', {
      forceNew: true,
      razorpayClient: {
        subscriptions: {
          create: async () => ({
            id: replacementSubId,
            status: 'created',
            short_url: 'https://rzp.io/i/legit',
          }),
        },
      },
    });
    assert(
      legitCreate.subscriptionId === replacementSubId && legitCreate.status === 'created',
      'Test 4: Unpaid local active drift does NOT trigger 409 block; user initiates clean new Silver checkout'
    );

    // -------------------------------------------------------------------------
    // TEST 5: Reconciliation detects & corrects local-active vs gateway-created drift preserving history
    // -------------------------------------------------------------------------
    await UserSubscription.collection.updateOne(
      { _id: driftSub._id },
      { $set: { createdAt: new Date('2020-01-01T00:00:00Z'), lastReconciledAt: null } }
    );
    const reconDriftRes = await runSubscriptionReconciliation({
      subscriptionIds: [driftSubId, authSubId, noTxSubId],
      batchSize: 50,
      razorpayClient: {
        subscriptions: {
          fetch: async (id) => {
            if (![driftSubId, authSubId, noTxSubId].includes(id)) {
              throw new Error(`Unexpected subscription in Test 5 mock: ${id}`);
            }
            return { id, status: 'created', paid_count: 0 };
          },
        },
      },
    });
    const driftSubAfter = await UserSubscription.findById(driftSub._id).lean();
    const driftTxPreserved = await PaymentTransaction.findById(driftTx._id).lean();
    assert(
      reconDriftRes.updated >= 1 &&
        driftSubAfter.status === 'pending' &&
        driftSubAfter.subscriptionStatus === 'created' &&
        driftSubAfter.autoRenew === false &&
        Boolean(driftSubAfter.metadata?.reconciliationDrift?.detectedAt) &&
        driftTxPreserved !== null &&
        driftTxPreserved.status === 'created',
      'Test 5: Reconciliation detects & reverts local-active/gateway-created drift to pending/created while preserving PaymentTransaction & audit trail'
    );

    // -------------------------------------------------------------------------
    // TEST 6: Reconciliation rejects gateway 'active' with paid_count=0 and no captured tx
    // -------------------------------------------------------------------------
    const userZeroPaid = await makeUser('zeropaid');
    const zeroPaidSubId = `sub_zeropaid_${runId}`;
    subIds.push(zeroPaidSubId);
    const zeroPaidDoc = await UserSubscription.create({
      user: userZeroPaid._id,
      plan: 'bronze',
      status: 'active',
      subscriptionStatus: 'active',
      paymentProvider: 'razorpay',
      razorpayPlanId: bronzePlanId,
      razorpaySubscriptionId: zeroPaidSubId,
      billingAmount: 9900,
      lastPaymentId: null,
    });
    await UserSubscription.collection.updateOne(
      { _id: zeroPaidDoc._id },
      { $set: { createdAt: new Date('2020-01-01T00:00:00Z'), lastReconciledAt: null } }
    );
    await runSubscriptionReconciliation({
      subscriptionIds: [zeroPaidSubId],
      batchSize: 50,
      razorpayClient: {
        subscriptions: {
          fetch: async (id) => {
            if (id !== zeroPaidSubId) {
              throw new Error(`Unexpected subscription in Test 6 mock: ${id}`);
            }
            return {
              id,
              status: 'active',
              paid_count: 0,
            };
          },
        },
      },
    });
    const zeroPaidAfter = await UserSubscription.findById(zeroPaidDoc._id).lean();
    const zeroPaidQuota = await getUserDownloadQuota(userZeroPaid._id);
    assert(
      zeroPaidAfter.status === 'pending' && zeroPaidQuota.subscriptionPlan === 'free',
      'Test 6: Reconciliation withholds paid status if gateway reports paid_count=0 with no captured payment'
    );

    // -------------------------------------------------------------------------
    // TEST 7: Verified captured payment activates Bronze (10), Silver (50), Gold (Unlimited) + enforces 409
    // -------------------------------------------------------------------------
    const nowUnix = Math.floor(Date.now() / 1000);
    const tiers = [
      { plan: 'bronze', planId: bronzePlanId, amount: 9900, expectedLimit: 10, unlimited: false },
      { plan: 'silver', planId: silverPlanId, amount: 19900, expectedLimit: 50, unlimited: false },
      { plan: 'gold', planId: goldPlanId, amount: 29900, expectedLimit: null, unlimited: true },
    ];

    let allPaidTiersPass = true;
    for (const t of tiers) {
      const u = await makeUser(`paid_${t.plan}`);
      const sId = `sub_paid_${t.plan}_${runId}`;
      const pId = `pay_paid_${t.plan}_${runId}`;
      subIds.push(sId);

      await UserSubscription.create({
        user: u._id,
        plan: t.plan,
        status: 'pending',
        subscriptionStatus: 'created',
        paymentProvider: 'razorpay',
        razorpayPlanId: t.planId,
        razorpaySubscriptionId: sId,
        billingInterval: 'monthly',
        billingAmount: t.amount,
        currency: 'INR',
      });

      const sig = computeCheckoutSubscriptionSignature(pId, sId, keySecret);
      await verifyCheckoutPayment(
        u._id,
        {
          razorpay_subscription_id: sId,
          razorpay_payment_id: pId,
          razorpay_signature: sig,
        },
        {
          razorpayClient: {
            payments: {
              fetch: async () => ({
                id: pId,
                status: 'captured',
                amount: t.amount,
                currency: 'INR',
                method: 'card',
              }),
            },
            subscriptions: {
              fetch: async () => ({
                id: sId,
                plan_id: t.planId,
                status: 'active',
                paid_count: 1,
                current_start: nowUnix,
                current_end: nowUnix + 30 * 86400,
              }),
            },
          },
        }
      );

      const q = await getUserDownloadQuota(u._id);
      const ent = await getUserDownloadEntitlement(u._id);
      const sum = await getUserSubscriptionSummary(u._id);

      let dupBlocked409 = false;
      try {
        await createRazorpaySubscription(u._id, 'gold');
      } catch (err) {
        dupBlocked409 = err.statusCode === 409;
      }

      if (
        q.subscriptionPlan !== t.plan ||
        q.dailyLimit !== t.expectedLimit ||
        q.isUnlimited !== t.unlimited ||
        ent.plan !== t.plan ||
        sum.currentPlan !== t.plan ||
        sum.activeSubscription === null ||
        !dupBlocked409
      ) {
        allPaidTiersPass = false;
        console.error('Tier mismatch:', t.plan, { q, ent, dupBlocked409 });
      }
    }
    assert(
      allPaidTiersPass,
      'Test 7: Verified captured payment grants Bronze (10/day), Silver (50/day), Gold (Unlimited/null) & enforces 409 duplicate guard'
    );

    // -------------------------------------------------------------------------
    // TEST 8: Live HTTP GET /subscriptions/me check confirms unpaid drift returns Free (1/day) to UI
    // -------------------------------------------------------------------------
    const driftToken = generateAccessToken({
      _id: userAuthOnly._id.toString(),
      role: 'user',
      username: userAuthOnly.username,
    });
    const meHttp = await fetch(`${API_BASE_URL}/subscriptions/me`, {
      headers: { Authorization: `Bearer ${driftToken}` },
    });
    const meJson = await meHttp.json();
    assert(
      meHttp.status === 200 &&
        meJson.data?.currentPlan === 'free' &&
        meJson.data?.dailyDownloadLimit === 1 &&
        meJson.data?.activeSubscription === null,
      'Test 8: HTTP GET /api/v1/subscriptions/me exposes Free (1/day) & activeSubscription=null for unverified subscription'
    );

    // -------------------------------------------------------------------------
    // TEST 9: Mocked reconciliation NEVER mutates real non-synthetic Razorpay subscription records
    // -------------------------------------------------------------------------
    const realFormatUser = await makeUser('realguard');
    const realFormatSubId = `sub_U99RealGuard${runId}`;
    subIds.push(realFormatSubId);
    const realFormatSub = await UserSubscription.create({
      user: realFormatUser._id,
      plan: 'silver',
      status: 'pending',
      subscriptionStatus: 'created',
      paymentProvider: 'razorpay',
      razorpayPlanId: silverPlanId,
      razorpaySubscriptionId: realFormatSubId,
      billingAmount: 19900,
    });
    await UserSubscription.collection.updateOne(
      { _id: realFormatSub._id },
      { $set: { createdAt: new Date('2020-01-01T00:00:00Z'), lastReconciledAt: null } }
    );
    let mockTouchedReal = false;
    await runSubscriptionReconciliation({
      subscriptionIds: [realFormatSubId],
      batchSize: 50,
      razorpayClient: {
        subscriptions: {
          fetch: async (id) => {
            if (id === realFormatSubId) mockTouchedReal = true;
            return { id, status: 'cancelled' };
          },
        },
      },
    });
    const realFormatAfter = await UserSubscription.findById(realFormatSub._id).lean();
    assert(
      !mockTouchedReal &&
        realFormatAfter.status === 'pending' &&
        realFormatAfter.subscriptionStatus === 'created' &&
        realFormatAfter.cancelledAt === null,
      'Test 9: Mocked reconciliation strictly skips non-synthetic real-format subscription records (real sub remains pending/created untouched)'
    );

    console.log('\n--------------------------------------------------------------------------------');
    console.log(`📊 Security Fix Suite Summary: ${passed} passed, ${failed} failed (Total: ${passed + failed})`);
    console.log('--------------------------------------------------------------------------------\n');

    if (failed > 0) {
      process.exitCode = 1;
    }
  } finally {
    await Promise.all([
      User.deleteMany({ _id: { $in: userIds } }),
      UserSubscription.deleteMany({
        $or: [{ user: { $in: userIds } }, { razorpaySubscriptionId: { $in: subIds } }],
      }),
      PaymentTransaction.deleteMany({ user: { $in: userIds } }),
      DownloadQuota.deleteMany({ user: { $in: userIds } }),
    ]).catch((err) => console.error('Cleanup error:', err.message));

    await mongoose.disconnect().catch(() => {});
  }
}

runSuite().catch(async (err) => {
  console.error('❌ Fatal Security Fix test error:', err);
  await mongoose.disconnect().catch(() => {});
  process.exitCode = 1;
});
