import dns from 'dns';
import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';
import mongoose from 'mongoose';

import { connectDB } from '../config/db.js';
import { getRazorpayConfig, getRazorpayInstance } from '../config/razorpay.config.js';
import UserSubscription from '../models/UserSubscription.model.js';
import PaymentTransaction from '../models/PaymentTransaction.model.js';
import RazorpayPlanMapping from '../models/RazorpayPlanMapping.model.js';
import {
  computeDefaultCycleEnd,
  runWithOptionalTransaction,
  getUserSubscriptionSummary,
} from '../services/razorpayVerification.service.js';
import {
  getOrCreateDailyQuota,
  getUserDownloadQuota,
} from '../services/downloadEntitlement.service.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

dotenv.config({ path: path.resolve(__dirname, '../../.env') });
dns.setServers(['8.8.8.8', '1.1.1.1']);

const TARGET_SUBSCRIPTION_ID = 'sub_U8FjwCFvCoVfxL';
const TARGET_PAYMENT_ID = 'pay_U8GKoBuUHjwmZh';
const EXPECTED_PLAN = 'silver';
const EXPECTED_AMOUNT_PAISE = 19900;
const EXPECTED_CURRENCY = 'INR';

function assertCondition(condition, message) {
  if (!condition) {
    const err = new Error(`VERIFICATION_FAILED: ${message}`);
    err.code = 'VERIFICATION_FAILED';
    throw err;
  }
}

async function runRecovery() {
  const rzpConfig = getRazorpayConfig();
  assertCondition(rzpConfig.isConfigured, 'Razorpay credentials are not configured');
  assertCondition(
    rzpConfig.mode === 'test' && rzpConfig.keyId.startsWith('rzp_test_'),
    `Expected Razorpay TEST mode, got mode=${rzpConfig.mode}`
  );

  await connectDB();

  const rzp = getRazorpayInstance();

  // Step 1: Independently fetch live Razorpay subscription, payment, and linked invoice
  const [gatewaySub, gatewayPay] = await Promise.all([
    rzp.subscriptions.fetch(TARGET_SUBSCRIPTION_ID),
    rzp.payments.fetch(TARGET_PAYMENT_ID),
  ]);

  let gatewayInvoice = null;
  if (gatewayPay?.invoice_id) {
    gatewayInvoice = await rzp.invoices.fetch(gatewayPay.invoice_id);
  }

  // Step 2: Verify Razorpay gateway state strictly
  assertCondition(
    gatewaySub?.id === TARGET_SUBSCRIPTION_ID,
    `Gateway subscription ID mismatch: ${gatewaySub?.id}`
  );
  assertCondition(
    gatewaySub?.status === 'active',
    `Gateway subscription status must be 'active', got '${gatewaySub?.status}'`
  );
  assertCondition(
    Number(gatewaySub?.paid_count || 0) >= 1,
    `Gateway paid_count must be >= 1, got ${gatewaySub?.paid_count}`
  );

  assertCondition(
    gatewayPay?.id === TARGET_PAYMENT_ID,
    `Gateway payment ID mismatch: ${gatewayPay?.id}`
  );
  assertCondition(
    gatewayPay?.status === 'captured' && gatewayPay?.captured === true,
    `Gateway payment must be captured, got status='${gatewayPay?.status}', captured=${gatewayPay?.captured}`
  );
  assertCondition(
    Number(gatewayPay?.amount) === EXPECTED_AMOUNT_PAISE,
    `Payment amount must be ${EXPECTED_AMOUNT_PAISE} paise, got ${gatewayPay?.amount}`
  );
  assertCondition(
    String(gatewayPay?.currency || '').toUpperCase() === EXPECTED_CURRENCY,
    `Payment currency must be ${EXPECTED_CURRENCY}, got ${gatewayPay?.currency}`
  );

  const invoiceSubId = gatewayInvoice?.subscription_id || null;
  const noteSubId = gatewayPay?.notes?.razorpay_subscription_id || gatewayPay?.notes?.subscription_id || null;
  assertCondition(
    invoiceSubId === TARGET_SUBSCRIPTION_ID || noteSubId === TARGET_SUBSCRIPTION_ID,
    `Payment ${TARGET_PAYMENT_ID} does not link to subscription ${TARGET_SUBSCRIPTION_ID} (invoice.subscription_id=${invoiceSubId}, noteSubId=${noteSubId})`
  );

  // Verify Silver plan mapping matches gateway subscription plan_id
  const planMapping = await RazorpayPlanMapping.findOne({
    plan: EXPECTED_PLAN,
    status: 'active',
    mode: 'test',
  }).lean();
  assertCondition(
    planMapping && planMapping.razorpayPlanId === gatewaySub.plan_id,
    `Silver plan mapping mismatch: DB mapped '${planMapping?.razorpayPlanId}' vs gateway '${gatewaySub.plan_id}'`
  );

  // Step 3: Verify local MongoDB UserSubscription & PaymentTransaction records
  const localSub = await UserSubscription.findOne({
    razorpaySubscriptionId: TARGET_SUBSCRIPTION_ID,
  });
  assertCondition(Boolean(localSub), `Local UserSubscription ${TARGET_SUBSCRIPTION_ID} not found`);
  assertCondition(
    localSub.plan === EXPECTED_PLAN,
    `Local subscription plan must be '${EXPECTED_PLAN}', got '${localSub.plan}'`
  );

  const localTx = await PaymentTransaction.findOne({
    providerPaymentId: TARGET_PAYMENT_ID,
    providerSubscriptionId: TARGET_SUBSCRIPTION_ID,
  }).lean();
  assertCondition(
    Boolean(localTx),
    `Matching PaymentTransaction (${TARGET_PAYMENT_ID} / ${TARGET_SUBSCRIPTION_ID}) not found`
  );
  assertCondition(
    localTx.status === 'captured',
    `Local PaymentTransaction status must be 'captured', got '${localTx.status}'`
  );
  assertCondition(
    localTx.signatureVerified === true,
    `Local PaymentTransaction.signatureVerified must be true, got ${localTx.signatureVerified}`
  );
  assertCondition(
    Number(localTx.amount) === EXPECTED_AMOUNT_PAISE,
    `Local PaymentTransaction amount mismatch: ${localTx.amount}`
  );

  const periodStart = gatewaySub.current_start
    ? new Date(gatewaySub.current_start * 1000)
    : localSub.startDate || new Date();
  const periodEnd = gatewaySub.current_end
    ? new Date(gatewaySub.current_end * 1000)
    : computeDefaultCycleEnd(periodStart);
  const chargeAt = gatewaySub.charge_at ? new Date(gatewaySub.charge_at * 1000) : periodEnd;
  const paymentCapturedAt = gatewayPay.created_at
    ? new Date(gatewayPay.created_at * 1000)
    : localTx.capturedAt || new Date();

  const alreadyRecovered =
    localSub.status === 'active' &&
    localSub.subscriptionStatus === 'active' &&
    localSub.lastPaymentId === TARGET_PAYMENT_ID &&
    !localSub.cancelledAt &&
    Boolean(localSub.metadata?.recoveryAudit?.verifiedPaymentId === TARGET_PAYMENT_ID);

  if (!alreadyRecovered) {
    await runWithOptionalTransaction(async (session) => {
      const targetDoc = await UserSubscription.findOne({
        _id: localSub._id,
        razorpaySubscriptionId: TARGET_SUBSCRIPTION_ID,
      }).session(session);

      assertCondition(Boolean(targetDoc), 'Target UserSubscription missing inside transaction');

      const existingMeta =
        targetDoc.metadata && typeof targetDoc.metadata === 'object' ? { ...targetDoc.metadata } : {};

      targetDoc.status = 'active';
      targetDoc.subscriptionStatus = 'active';
      targetDoc.lastPaymentId = TARGET_PAYMENT_ID;
      targetDoc.paymentId = TARGET_PAYMENT_ID;
      targetDoc.lastSuccessfulPaymentAt = paymentCapturedAt;
      targetDoc.currentPeriodStart = periodStart;
      targetDoc.currentPeriodEnd = periodEnd;
      targetDoc.endDate = periodEnd;
      targetDoc.effectiveExpiryDate = periodEnd;
      targetDoc.nextBillingAt = chargeAt;
      targetDoc.autoRenew = true;
      targetDoc.cancelAtCycleEnd = false;
      targetDoc.cancelledAt = null;
      targetDoc.cancellationRequestedAt = null;
      targetDoc.cancellationReason = null;
      targetDoc.lastFailureReason = null;
      targetDoc.metadata = {
        ...existingMeta,
        recoveryAudit: {
          recoveredAt: new Date().toISOString(),
          reason:
            'Gateway-verified Option A recovery after pre-fix mocked reconciliation sweep marked local subscription cancelled',
          verifiedSubscriptionId: TARGET_SUBSCRIPTION_ID,
          verifiedPaymentId: TARGET_PAYMENT_ID,
          verifiedInvoiceId: gatewayInvoice?.id || gatewayPay.invoice_id || null,
          verifiedGatewayStatus: gatewaySub.status,
          verifiedPaidCount: Number(gatewaySub.paid_count || 0),
          verifiedAmountPaise: Number(gatewayPay.amount),
          previousLocalStatus: localSub.status,
          previousLocalSubscriptionStatus: localSub.subscriptionStatus,
          previousCancelledAt: localSub.cancelledAt ? localSub.cancelledAt.toISOString() : null,
        },
      };

      await targetDoc.save({ session });
    });
  }

  // Step 4: Refresh today's DownloadQuota snapshot for the user
  await getOrCreateDailyQuota(localSub.user);

  const [updatedSub, updatedQuota, updatedSummary] = await Promise.all([
    UserSubscription.findById(localSub._id).lean(),
    getUserDownloadQuota(localSub.user),
    getUserSubscriptionSummary(localSub.user),
  ]);

  const result = {
    recovered: !alreadyRecovered,
    alreadyRecovered,
    razorpayVerification: {
      mode: rzpConfig.mode,
      subscriptionId: gatewaySub.id,
      gatewayStatus: gatewaySub.status,
      paidCount: gatewaySub.paid_count,
      planId: gatewaySub.plan_id,
      paymentId: gatewayPay.id,
      paymentStatus: gatewayPay.status,
      amountPaise: gatewayPay.amount,
      currency: gatewayPay.currency,
      invoiceId: gatewayInvoice?.id || gatewayPay.invoice_id || null,
      invoiceSubscriptionId: invoiceSubId,
      currentPeriodStart: periodStart.toISOString(),
      currentPeriodEnd: periodEnd.toISOString(),
    },
    localDbState: {
      userSubscriptionObjectId: String(updatedSub._id),
      userId: String(updatedSub.user),
      razorpaySubscriptionId: updatedSub.razorpaySubscriptionId,
      plan: updatedSub.plan,
      status: updatedSub.status,
      subscriptionStatus: updatedSub.subscriptionStatus,
      lastPaymentId: updatedSub.lastPaymentId,
      cancelledAt: updatedSub.cancelledAt,
      currentPeriodEnd: updatedSub.currentPeriodEnd,
      paymentTransactionStatus: localTx.status,
      signatureVerified: localTx.signatureVerified,
      dailyQuota: {
        plan: updatedQuota.plan,
        dailyLimit: updatedQuota.dailyLimit,
        isUnlimited: updatedQuota.isUnlimited,
        usedCount: updatedQuota.usedCount,
        remainingDownloads: updatedQuota.remainingDownloads,
      },
      summaryActivePlan: updatedSummary.plan,
      summarySubscriptionStatus: updatedSummary.activeSubscription?.subscriptionStatus || null,
    },
  };

  console.log(JSON.stringify(result, null, 2));
}

runRecovery()
  .catch((error) => {
    console.error('❌ Silver subscription recovery failed:', error?.message || error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await mongoose.disconnect().catch(() => {});
  });
