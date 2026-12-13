import React, { useState, useEffect, useCallback, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  X,
  Sparkles,
  ShieldAlert,
  CheckCircle2,
  Info,
  Clock,
  CreditCard,
  RefreshCw,
  Loader2,
} from 'lucide-react';
import SubscriptionPlanCard from './SubscriptionPlanCard.jsx';
import {
  SUBSCRIPTION_PLANS,
  VALID_PLAN_IDS,
  normalizePlan,
  isPaidPlan,
} from '../../config/subscriptionPlans.config.js';
import { userSubscriptionService } from '../../services/index.js';
import { openRazorpaySubscriptionCheckout } from '../../services/razorpayCheckout.service.js';
import { useAuthStore } from '../../store/authStore.js';

/**
 * Subscription Plans Modal / Interface Component
 * 
 * Renders all 4 plans, handles customer selection, initiates backend subscription
 * creation, launches Razorpay Checkout.js, submits callback credentials for strict
 * backend verification, and displays verified/pending/active state transitions.
 */
export default function SubscriptionPlansModal({
  isOpen = true,
  onClose = () => {},
  currentPlan: currentPlanProp,
  isModal = true,
  onSubscriptionUpdated,
}) {
  const navigate = useNavigate();
  const { user, isAuthenticated } = useAuthStore();

  const [authoritativePlan, setAuthoritativePlan] = useState(
    normalizePlan(currentPlanProp || user?.subscriptionPlan || 'free')
  );

  useEffect(() => {
    setAuthoritativePlan(normalizePlan(currentPlanProp || user?.subscriptionPlan || 'free'));
  }, [currentPlanProp, user?.subscriptionPlan]);

  const currentPlan = authoritativePlan;

  // ─── Component State ───────────────────────────────────────────────────
  // 'idle' | 'creating_subscription' | 'opening_checkout' | 'awaiting_authorization' | 'verifying_payment' | 'verification_pending' | 'activated' | 'failed' | 'dismissed'
  const [checkoutState, setCheckoutState] = useState('idle');
  const [selectedPlanForCheckout, setSelectedPlanForCheckout] = useState(null);
  const [errorMessage, setErrorMessage] = useState(null);
  const [pendingAuthDetails, setPendingAuthDetails] = useState(null);
  const [activatedDetails, setActivatedDetails] = useState(null);
  const [isRefreshingStatus, setIsRefreshingStatus] = useState(false);

  // Prevents duplicate verify-payment API calls for the same payment ID
  const verifyingPaymentIdRef = useRef(null);

  // Close modal on escape key
  useEffect(() => {
    if (!isModal || !isOpen) return;
    const handleKeyDown = (e) => {
      if (
        e.key === 'Escape' &&
        checkoutState !== 'creating_subscription' &&
        checkoutState !== 'opening_checkout' &&
        checkoutState !== 'verifying_payment'
      ) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isModal, isOpen, checkoutState, onClose]);

  // ─── Backend Payment Verification Handler ─────────────────────────────
  const verifyPaymentWithBackend = useCallback(
    async (paymentResponse, planId, planName) => {
      const paymentId = paymentResponse?.razorpay_payment_id;
      const subscriptionId = paymentResponse?.razorpay_subscription_id;
      const signature = paymentResponse?.razorpay_signature;

      if (!paymentId || !subscriptionId || !signature) {
        setCheckoutState('failed');
        setErrorMessage('Incomplete payment response from Razorpay Checkout. Please contact support if charged.');
        return;
      }

      // Guard against duplicate verification invocations for the same payment ID
      if (verifyingPaymentIdRef.current === paymentId) {
        return;
      }
      verifyingPaymentIdRef.current = paymentId;

      setCheckoutState('verifying_payment');
      setPendingAuthDetails({
        paymentId,
        subscriptionId,
        plan: planId,
        planName,
      });

      try {
        const res = await userSubscriptionService.verifyPayment({
          razorpay_payment_id: paymentId,
          razorpay_subscription_id: subscriptionId,
          razorpay_signature: signature,
        });

        const verifyData = res.data?.data;

        if (verifyData?.verified === true && verifyData?.activated === true && verifyData?.status === 'active') {
          // ONLY activate UI/quota refresh after backend confirms active verified state
          const confirmedPlan = normalizePlan(verifyData.plan || planId);
          setAuthoritativePlan(confirmedPlan);
          setActivatedDetails({
            plan: confirmedPlan,
            planName: verifyData.planName || planName,
            dailyDownloadLimit: verifyData.dailyDownloadLimit,
            paymentId: verifyData.paymentId || paymentId,
            subscriptionId: verifyData.subscriptionId || subscriptionId,
          });
          setCheckoutState('activated');
          setPendingAuthDetails(null);

          onSubscriptionUpdated?.(verifyData);
          if (typeof window !== 'undefined') {
            window.dispatchEvent(new CustomEvent('streamvibe:subscription-updated', { detail: verifyData }));
          }
        } else {
          // Signature verified, but gateway payment/subscription is still pending capture or webhook activation.
          // STRICTLY preserve current quota and remain in verification_pending state.
          setCheckoutState('verification_pending');
          setPendingAuthDetails({
            paymentId,
            subscriptionId,
            plan: planId,
            planName: verifyData?.planName || planName,
            message:
              verifyData?.message ||
              res.data?.message ||
              'Payment authorized. Awaiting final gateway confirmation before unlocking your quota.',
          });
        }
      } catch (verifyErr) {
        console.error('[RazorpayVerify] Backend verification failed:', verifyErr);
        const isTimeoutOrNetwork =
          verifyErr?.code === 'ECONNABORTED' ||
          verifyErr?.response?.status === 504 ||
          !verifyErr?.response;

        if (verifyErr?.response?.status === 401) {
          verifyingPaymentIdRef.current = null;
          setCheckoutState('failed');
          setPendingAuthDetails(null);
          setErrorMessage(
            'Your session expired while completing checkout. Please log in again and check your subscription status.'
          );
          navigate('/login?redirect=/plans');
        } else if (isTimeoutOrNetwork) {
          // Safe timeout handling: keep quota untouched and show Check Status banner so user does not double-pay
          setCheckoutState('verification_pending');
          setPendingAuthDetails({
            paymentId,
            subscriptionId,
            plan: planId,
            planName,
            message:
              'Verification timed out while contacting the server. Click "Check Status" in a moment to confirm whether activation completed.',
          });
        } else {
          verifyingPaymentIdRef.current = null;
          setCheckoutState('failed');
          setPendingAuthDetails(null);
          setErrorMessage(
            verifyErr.response?.data?.message ||
              verifyErr.message ||
              'Payment verification could not confirm activation. Your quota remains unchanged.'
          );
        }
      } finally {
        setSelectedPlanForCheckout(null);
      }
    },
    [onSubscriptionUpdated, navigate]
  );

  // ─── Check Backend Status Manually While Verification Pending ─────────
  const handleRefreshPendingStatus = useCallback(async () => {
    if (isRefreshingStatus) return;
    setIsRefreshingStatus(true);
    try {
      const res = await userSubscriptionService.getMySubscription();
      const summary = res.data?.data;
      if (summary?.activeSubscription && summary.currentPlan && summary.currentPlan !== 'free') {
        const activePlan = normalizePlan(summary.currentPlan);
        setAuthoritativePlan(activePlan);
        setActivatedDetails({
          plan: activePlan,
          planName: summary.planName,
          dailyDownloadLimit: summary.entitlement?.dailyLimit ?? null,
          subscriptionId: summary.activeSubscription.razorpaySubscriptionId,
        });
        setCheckoutState('activated');
        setPendingAuthDetails(null);
        onSubscriptionUpdated?.(summary);
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('streamvibe:subscription-updated', { detail: summary }));
        }
      }
    } catch {
      // Non-blocking status check failure
    } finally {
      setIsRefreshingStatus(false);
    }
  }, [isRefreshingStatus, onSubscriptionUpdated]);

  // ─── Plan Selection Handler ───────────────────────────────────────────
  const handleSelectPlan = useCallback(
    async (planId) => {
      // 1. Guard against duplicate clicks during active checkout or verification flow
      if (
        checkoutState === 'creating_subscription' ||
        checkoutState === 'opening_checkout' ||
        checkoutState === 'verifying_payment'
      ) {
        return;
      }

      setErrorMessage(null);
      verifyingPaymentIdRef.current = null;

      // 2. Free tier must never initiate Razorpay checkout
      if (!isPaidPlan(planId)) {
        setErrorMessage('The Free tier is active by default and does not require checkout.');
        return;
      }

      // 3. User must be authenticated to purchase a subscription
      if (!isAuthenticated || !user) {
        navigate('/login?redirect=/plans');
        return;
      }

      // 4. Check if user already holds this plan
      if (currentPlan === planId) {
        setErrorMessage(`You already have an active ${SUBSCRIPTION_PLANS[planId]?.name || planId} plan.`);
        return;
      }

      try {
        setSelectedPlanForCheckout(planId);
        setCheckoutState('creating_subscription');

        // 5. Backend Subscription Creation: POST /api/v1/subscriptions/create
        // Sends ONLY the plan identifier. No client-supplied pricing or Plan IDs.
        const res = await userSubscriptionService.createSubscription(planId);

        if (!res.data?.success || !res.data?.data?.subscriptionId) {
          throw new Error(res.data?.message || 'Failed to create subscription session.');
        }

        const checkoutData = res.data.data;
        setCheckoutState('opening_checkout');

        // 6. Launch Official Razorpay Checkout.js modal
        await openRazorpaySubscriptionCheckout(checkoutData, user, {
          onSuccess: (paymentResponse) => {
            // CRITICAL: Checkout callback is NEVER proof of verified payment.
            // Immediately verify signature & payment state on the backend before unlocking anything.
            verifyPaymentWithBackend(paymentResponse, planId, checkoutData.planName);
          },
          onDismiss: () => {
            setCheckoutState('dismissed');
            setSelectedPlanForCheckout(null);
          },
          onFailure: (err) => {
            console.error('[Razorpay] Payment Authorization Failed:', err);
            setCheckoutState('failed');
            setErrorMessage(
              err.description || err.message || 'Payment authorization was declined or failed. Please try again.'
            );
            setSelectedPlanForCheckout(null);
          },
        });

        setCheckoutState((prev) => (prev === 'opening_checkout' ? 'awaiting_authorization' : prev));
      } catch (err) {
        console.error('Subscription checkout error:', err);
        setCheckoutState('failed');
        setSelectedPlanForCheckout(null);

        if (err.response?.status === 401) {
          setErrorMessage('Your session has expired. Please log in again to continue.');
          navigate('/login?redirect=/plans');
        } else if (err.response?.status === 409) {
          setErrorMessage(
            err.response?.data?.message ||
              `You already have an active subscription for this plan.`
          );
        } else if (err.response?.status === 503 || err.response?.status === 504 || err.code === 'ECONNABORTED') {
          setErrorMessage(
            'The payment gateway took too long to respond or is temporarily unavailable. Please try again in a few moments.'
          );
        } else if (err.response?.status === 400) {
          setErrorMessage(err.response?.data?.message || 'Invalid subscription plan selected.');
        } else {
          setErrorMessage(
            err.message || 'An unexpected error occurred while preparing your subscription. Please try again.'
          );
        }
      }
    },
    [checkoutState, isAuthenticated, user, currentPlan, navigate, verifyPaymentWithBackend]
  );

  if (isModal && !isOpen) {
    return null;
  }

  const content = (
    <div className="w-full">
      {/* Header */}
      <div className="text-center max-w-2xl mx-auto mb-8">
        <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-[#FF3038]/10 border border-[#FF3038]/20 text-[#FF3038] text-xs font-semibold uppercase tracking-wider mb-3">
          <Sparkles className="w-3.5 h-3.5" />
          <span>StreamVibe Premium Membership</span>
        </div>
        <h2 className="text-2xl md:text-3xl font-extrabold text-sv-text tracking-tight">
          Flexible Daily Video Downloads
        </h2>
        <p className="text-sm text-sv-text-muted mt-2">
          Choose a recurring monthly plan that fits your offline viewing lifestyle. Cancel anytime
          without penalty.
        </p>
      </div>

      {/* Verifying Payment Banner */}
      {checkoutState === 'verifying_payment' && (
        <div className="mb-6 p-4 rounded-2xl bg-blue-500/10 border border-blue-500/30 text-blue-800 dark:text-blue-200 animate-fade-in shadow-lg">
          <div className="flex items-start gap-3">
            <Loader2 className="w-5 h-5 text-blue-500 dark:text-blue-400 shrink-0 mt-0.5 animate-spin" />
            <div className="flex-1">
              <h4 className="text-sm font-bold text-sv-text">Verifying Payment with Server...</h4>
              <p className="text-xs text-blue-700 dark:text-blue-200/90 mt-1 leading-relaxed">
                Confirming cryptographic payment signature and gateway status for
                {pendingAuthDetails?.planName ? ` ${pendingAuthDetails.planName}` : ' your subscription'}.
                Please do not close this window.
              </p>
            </div>
          </div>
        </div>
      )}

      {/* Backend-Verified Subscription Activated Banner */}
      {checkoutState === 'activated' && activatedDetails && (
        <div className="mb-6 p-4 rounded-2xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-800 dark:text-emerald-200 animate-fade-in shadow-lg">
          <div className="flex items-start gap-3">
            <CheckCircle2 className="w-5 h-5 text-emerald-500 dark:text-emerald-400 shrink-0 mt-0.5" />
            <div className="flex-1">
              <h4 className="text-sm font-bold text-sv-text">
                {activatedDetails.planName} Activated!
              </h4>
              <p className="text-xs text-emerald-700 dark:text-emerald-200/90 mt-1 leading-relaxed">
                Your payment has been verified and confirmed by our backend. Your daily download allowance
                is now{' '}
                <strong>
                  {activatedDetails.dailyDownloadLimit === null
                    ? 'Unlimited videos / day'
                    : `${activatedDetails.dailyDownloadLimit} videos / day`}
                </strong>
                .
              </p>
              <div className="mt-3 flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setCheckoutState('idle');
                    setActivatedDetails(null);
                  }}
                  className="text-xs font-semibold text-white bg-emerald-600 hover:bg-emerald-700 px-3 py-1.5 rounded-lg border border-emerald-500/40 transition-colors cursor-pointer"
                >
                  Continue
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Verification Pending Banner */}
      {checkoutState === 'verification_pending' && (
        <div className="mb-6 p-4 rounded-2xl bg-amber-500/10 border border-amber-500/30 text-amber-800 dark:text-amber-200 animate-fade-in shadow-lg">
          <div className="flex items-start gap-3">
            <Clock className="w-5 h-5 text-amber-500 dark:text-amber-400 shrink-0 mt-0.5 animate-pulse" />
            <div className="flex-1">
              <h4 className="text-sm font-bold text-sv-text">Payment Authorized – Verification Pending</h4>
              <p className="text-xs text-amber-800 dark:text-amber-300/90 mt-1 leading-relaxed">
                Your authorization has been recorded with the payment gateway
                {pendingAuthDetails?.paymentId && (
                  <span className="font-mono text-xs ml-1 font-semibold">
                    (ID: {pendingAuthDetails.paymentId})
                  </span>
                )}
                . {pendingAuthDetails?.message || 'In accordance with secure payment processing, your new download quota will be unlocked once payment confirmation is completed on the server.'}
              </p>
              <div className="mt-3 flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleRefreshPendingStatus}
                  disabled={isRefreshingStatus}
                  className="inline-flex items-center gap-1.5 text-xs font-semibold text-white bg-amber-600 hover:bg-amber-700 px-3 py-1.5 rounded-lg border border-amber-500/40 transition-colors cursor-pointer disabled:opacity-50"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${isRefreshingStatus ? 'animate-spin' : ''}`} />
                  <span>{isRefreshingStatus ? 'Checking...' : 'Check Status'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setCheckoutState('idle');
                    setPendingAuthDetails(null);
                  }}
                  className="text-xs font-semibold text-sv-text-secondary hover:text-sv-text bg-sv-subtle hover:bg-sv-subtle-hover px-3 py-1.5 rounded-lg border border-sv-border transition-colors cursor-pointer"
                >
                  Dismiss Notice
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Dismissed Feedback */}
      {checkoutState === 'dismissed' && (
        <div className="mb-6 p-3.5 rounded-xl bg-sv-subtle border border-sv-border text-sv-text-secondary text-xs flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Info className="w-4 h-4 text-sv-text-muted shrink-0" />
            <span>Checkout was closed. You have not been charged.</span>
          </div>
          <button
            type="button"
            onClick={() => setCheckoutState('idle')}
            className="text-xs text-sv-text-muted hover:text-sv-text underline ml-2"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Error Feedback */}
      {errorMessage && (
        <div className="mb-6 p-3.5 rounded-xl bg-red-500/10 border border-red-500/30 text-red-700 dark:text-red-300 text-xs flex items-start gap-2.5">
          <ShieldAlert className="w-4 h-4 text-red-500 dark:text-red-400 shrink-0 mt-0.5" />
          <div className="flex-1">
            <span className="font-semibold block text-red-800 dark:text-red-200">Checkout Error</span>
            <span>{errorMessage}</span>
          </div>
          <button
            type="button"
            onClick={() => setErrorMessage(null)}
            className="text-red-500 dark:text-red-400 hover:text-red-700 dark:hover:text-red-200 p-0.5"
            aria-label="Dismiss error"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Plan Cards Grid: 1 col on mobile, 2 cols on tablet, 4 cols on desktop */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-5">
        {VALID_PLAN_IDS.map((planId) => {
          const planConfig = SUBSCRIPTION_PLANS[planId];
          const isCurrent = currentPlan === planId;
          const isProcessingThis =
            (checkoutState === 'creating_subscription' ||
              checkoutState === 'opening_checkout' ||
              checkoutState === 'verifying_payment') &&
            selectedPlanForCheckout === planId;

          return (
            <SubscriptionPlanCard
              key={planId}
              plan={planConfig}
              isCurrentPlan={isCurrent}
              isProcessing={
                checkoutState === 'creating_subscription' ||
                checkoutState === 'opening_checkout' ||
                checkoutState === 'verifying_payment'
              }
              isSelectedForCheckout={isProcessingThis}
              onSelectPlan={handleSelectPlan}
            />
          );
        })}
      </div>

      {/* Security and Trust Footer */}
      <div className="mt-8 pt-6 border-t border-sv-border/60 flex flex-wrap items-center justify-between gap-4 text-xs text-sv-text-subtle">
        <div className="flex items-center gap-2">
          <CreditCard className="w-4 h-4 text-sv-text-muted" />
          <span>Secure 256-bit SSL encrypted recurring payment via Razorpay</span>
        </div>
        <div className="flex items-center gap-4">
          <span>Monthly auto-renewal</span>
          <span>•</span>
          <span>Cancel anytime in your profile</span>
        </div>
      </div>
    </div>
  );

  if (!isModal) {
    return content;
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 sm:p-6 overflow-y-auto bg-black/60 dark:bg-black/80 backdrop-blur-md animate-fade-in">
      <div className="relative w-full max-w-6xl bg-sv-elevated border border-sv-border rounded-3xl p-6 sm:p-8 md:p-10 shadow-2xl shadow-black/25 dark:shadow-black/80 my-8 max-h-[90vh] overflow-y-auto">
        {/* Close Button */}
        <button
          type="button"
          onClick={onClose}
          className="absolute top-5 right-5 p-2 rounded-full text-sv-text-muted hover:text-sv-text bg-sv-subtle hover:bg-sv-subtle-hover transition-colors cursor-pointer"
          aria-label="Close subscription plans"
        >
          <X className="w-5 h-5" />
        </button>

        {content}
      </div>
    </div>
  );
}
