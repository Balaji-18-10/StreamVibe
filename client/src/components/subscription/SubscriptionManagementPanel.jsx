import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  CreditCard,
  Calendar,
  AlertTriangle,
  CheckCircle2,
  XCircle,
  Clock,
  RefreshCw,
  Receipt,
  ShieldAlert,
  ChevronLeft,
  ChevronRight,
  X,
  Download,
  RotateCcw,
} from 'lucide-react';
import Button from '../ui/Button.jsx';
import { userSubscriptionService } from '../../services/index.js';
import { useAuthStore } from '../../store/authStore.js';

function formatDate(dateInput) {
  if (!dateInput) return '—';
  try {
    return new Intl.DateTimeFormat('en-IN', {
      dateStyle: 'medium',
      timeStyle: 'short',
      timeZone: 'Asia/Kolkata',
    }).format(new Date(dateInput));
  } catch {
    return '—';
  }
}

function formatShortDate(dateInput) {
  if (!dateInput) return '—';
  try {
    return new Intl.DateTimeFormat('en-IN', {
      dateStyle: 'medium',
      timeZone: 'Asia/Kolkata',
    }).format(new Date(dateInput));
  } catch {
    return '—';
  }
}

const SUB_STATUS_STYLES = {
  active: {
    label: 'Active',
    className: 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border-emerald-500/30',
  },
  cancel_scheduled: {
    label: 'Cancels at Period End',
    className: 'bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-500/30',
  },
  pending: {
    label: 'Pending Renewal / Auth',
    className: 'bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-500/30',
  },
  authenticated: {
    label: 'Authorized (Pending Charge)',
    className: 'bg-blue-500/10 text-blue-700 dark:text-blue-300 border-blue-500/30',
  },
  halted: {
    label: 'Halted (Payment Failed)',
    className: 'bg-rose-500/10 text-rose-700 dark:text-rose-400 border-rose-500/30',
  },
  cancelled: {
    label: 'Cancelled',
    className: 'bg-sv-subtle text-sv-text-secondary border-sv-border',
  },
  completed: {
    label: 'Completed',
    className: 'bg-sv-subtle text-sv-text-secondary border-sv-border',
  },
  expired: {
    label: 'Expired',
    className: 'bg-sv-subtle text-sv-text-muted border-sv-border',
  },
  free: {
    label: 'Free Tier',
    className: 'bg-sv-subtle text-sv-text-secondary border-sv-border',
  },
};

const PAYMENT_STATUS_STYLES = {
  captured: 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border-emerald-500/30',
  authorized: 'bg-blue-500/10 text-blue-700 dark:text-blue-300 border-blue-500/30',
  pending: 'bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-500/30',
  created: 'bg-sv-subtle text-sv-text-muted border-sv-border',
  failed: 'bg-rose-500/10 text-rose-700 dark:text-rose-400 border-rose-500/30',
  refunded: 'bg-purple-500/10 text-purple-700 dark:text-purple-300 border-purple-500/30',
};

/**
 * Subscription Management & Billing History Panel
 * Connects directly to authoritative backend subscription, cancellation, and history endpoints.
 */
export default function SubscriptionManagementPanel({ onSubscriptionUpdated }) {
  const { isAuthenticated } = useAuthStore();

  const [summary, setSummary] = useState(null);
  const [isLoadingSummary, setIsLoadingSummary] = useState(true);
  const [summaryError, setSummaryError] = useState(null);

  const [transactions, setTransactions] = useState([]);
  const [pagination, setPagination] = useState({ page: 1, limit: 8, totalPages: 1, total: 0 });
  const [statusFilter, setStatusFilter] = useState('all');
  const [isLoadingHistory, setIsLoadingHistory] = useState(true);
  const [historyError, setHistoryError] = useState(null);

  // Cancellation modal & feedback states
  const [showCancelModal, setShowCancelModal] = useState(false);
  const [cancelMode, setCancelMode] = useState('cycle_end'); // 'cycle_end' | 'immediate'
  const [cancelReason, setCancelReason] = useState('');
  const [isCancelling, setIsCancelling] = useState(false);
  const [actionFeedback, setActionFeedback] = useState(null);
  const cancelLockRef = useRef(false);

  const fetchSummary = useCallback(async () => {
    if (!isAuthenticated) {
      setIsLoadingSummary(false);
      return;
    }
    setIsLoadingSummary(true);
    setSummaryError(null);
    try {
      const res = await userSubscriptionService.getMySubscription();
      if (res.data?.success) {
        setSummary(res.data.data);
      }
    } catch (err) {
      setSummaryError(err.response?.data?.message || 'Unable to load subscription details.');
    } finally {
      setIsLoadingSummary(false);
    }
  }, [isAuthenticated]);

  const fetchHistory = useCallback(
    async (page = 1) => {
      if (!isAuthenticated) {
        setIsLoadingHistory(false);
        return;
      }
      setIsLoadingHistory(true);
      setHistoryError(null);
      try {
        const res = await userSubscriptionService.getHistory({
          page,
          limit: 8,
          status: statusFilter !== 'all' ? statusFilter : undefined,
        });
        if (res.data?.success) {
          setTransactions(res.data.data.transactions || []);
          setPagination(
            res.data.data.pagination || { page: 1, limit: 8, totalPages: 1, total: 0 }
          );
        }
      } catch (err) {
        setHistoryError(err.response?.data?.message || 'Unable to load payment history.');
      } finally {
        setIsLoadingHistory(false);
      }
    },
    [isAuthenticated, statusFilter]
  );

  useEffect(() => {
    fetchSummary();
    fetchHistory(1);
  }, [fetchSummary, fetchHistory]);

  // Listen for checkout verification/activation events
  useEffect(() => {
    const handleSubUpdate = () => {
      fetchSummary();
      fetchHistory(1);
    };
    window.addEventListener('streamvibe:subscription-updated', handleSubUpdate);
    return () => window.removeEventListener('streamvibe:subscription-updated', handleSubUpdate);
  }, [fetchSummary, fetchHistory]);

  const handleConfirmCancel = async () => {
    // Prevent duplicate cancellation clicks
    if (cancelLockRef.current || isCancelling) return;

    const targetSub = summary?.activeSubscription || summary?.pendingSubscription;
    if (!targetSub?.razorpaySubscriptionId) return;

    cancelLockRef.current = true;
    setIsCancelling(true);
    setActionFeedback(null);

    try {
      const isImmediate = cancelMode === 'immediate';
      const res = await userSubscriptionService.cancelSubscription({
        subscriptionId: targetSub.razorpaySubscriptionId,
        cancelAtCycleEnd: !isImmediate,
        immediate: isImmediate,
        reason: cancelReason.trim() || undefined,
      });

      if (res.data?.success) {
        setShowCancelModal(false);
        setCancelReason('');
        setActionFeedback({
          type: 'success',
          text: res.data.message || 'Subscription cancellation confirmed.',
        });
        await Promise.all([fetchSummary(), fetchHistory(1)]);
        onSubscriptionUpdated?.(res.data.data);
        window.dispatchEvent(new CustomEvent('streamvibe:subscription-updated'));
      }
    } catch (err) {
      const isTimeout = err?.code === 'ECONNABORTED' || err?.response?.status === 504;
      setActionFeedback({
        type: 'error',
        text: isTimeout
          ? 'Cancellation request timed out. Click "Refresh Status" before retrying so you do not duplicate requests.'
          : err.response?.data?.message ||
            err.message ||
            'Failed to cancel subscription with payment gateway. Your subscription remains unchanged.',
      });
    } finally {
      cancelLockRef.current = false;
      setIsCancelling(false);
    }
  };

  if (!isAuthenticated) {
    return null;
  }

  const effectiveStatusKey = summary?.cancelAtCycleEnd
    ? 'cancel_scheduled'
    : summary?.subscriptionStatus || 'free';
  const statusMeta = SUB_STATUS_STYLES[effectiveStatusKey] || SUB_STATUS_STYLES.free;

  const cancellableSub = summary?.activeSubscription || summary?.pendingSubscription;
  const canCancel = Boolean(
    cancellableSub &&
      !summary?.cancelAtCycleEnd &&
      !['cancelled', 'completed', 'halted', 'expired'].includes(summary?.subscriptionStatus)
  );

  const isFailedOrPendingRenewal =
    summary?.subscriptionStatus === 'pending' ||
    summary?.subscriptionStatus === 'halted' ||
    summary?.latestPayment?.status === 'failed';

  return (
    <div id="manage" className="space-y-8 mb-12">
      {/* ─── Subscription Status Dashboard ─────────────────────────────────── */}
      <div className="bg-sv-surface border border-sv-border rounded-3xl p-6 sm:p-8 shadow-xl">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-5 border-b border-sv-border/60">
          <div>
            <h3 className="text-xl font-bold text-sv-text tracking-tight flex items-center gap-2.5">
              <CreditCard className="w-5 h-5 text-[#FF3038]" />
              <span>Manage Your Subscription</span>
            </h3>
            <p className="text-xs text-sv-text-muted mt-1">
              Live billing cycle, renewal status, download quota, and cancellation controls.
            </p>
          </div>

          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={() => {
                fetchSummary();
                fetchHistory(pagination.page);
              }}
              disabled={isLoadingSummary}
              className="flex items-center gap-1.5 text-xs font-medium text-sv-text-secondary hover:text-sv-text bg-sv-subtle hover:bg-sv-subtle-hover px-3 py-2 rounded-xl border border-sv-border transition-colors cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isLoadingSummary ? 'animate-spin text-[#FF3038]' : ''}`} />
              <span>Refresh Status</span>
            </button>

            {canCancel && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  setCancelMode(summary?.activeSubscription ? 'cycle_end' : 'immediate');
                  setActionFeedback(null);
                  setShowCancelModal(true);
                }}
                className="border-rose-500/40 text-rose-600 dark:text-rose-400 hover:bg-rose-500/10 hover:text-rose-700 dark:hover:text-rose-300"
              >
                Cancel Subscription
              </Button>
            )}
          </div>
        </div>

        {/* Action Feedback Banner */}
        {actionFeedback && (
          <div
            className={`mt-5 p-3.5 rounded-xl border text-xs flex items-start justify-between gap-3 ${
              actionFeedback.type === 'success'
                ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-800 dark:text-emerald-200'
                : 'bg-rose-500/10 border-rose-500/30 text-rose-800 dark:text-rose-200'
            }`}
          >
            <div className="flex items-start gap-2.5">
              {actionFeedback.type === 'success' ? (
                <CheckCircle2 className="w-4 h-4 text-emerald-500 dark:text-emerald-400 shrink-0 mt-0.5" />
              ) : (
                <ShieldAlert className="w-4 h-4 text-rose-500 dark:text-rose-400 shrink-0 mt-0.5" />
              )}
              <span>{actionFeedback.text}</span>
            </div>
            <button
              type="button"
              onClick={() => setActionFeedback(null)}
              className="text-sv-text-muted hover:text-sv-text p-0.5"
              aria-label="Dismiss message"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* Summary Loading / Error */}
        {isLoadingSummary ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 mt-6">
            {[1, 2, 3, 4].map((idx) => (
              <div key={idx} className="h-24 rounded-2xl bg-sv-skeleton animate-pulse border border-sv-border" />
            ))}
          </div>
        ) : summaryError ? (
          <div className="mt-6 p-4 rounded-2xl bg-rose-500/10 border border-rose-500/30 text-xs text-rose-700 dark:text-rose-300 flex items-center justify-between">
            <span>{summaryError}</span>
            <button
              type="button"
              onClick={fetchSummary}
              className="underline text-sv-text font-semibold ml-3"
            >
              Retry
            </button>
          </div>
        ) : summary ? (
          <>
            {/* Failed Payment / Pending / Recovery Status Alert */}
            {isFailedOrPendingRenewal && (
              <div className="mt-5 p-4 rounded-2xl bg-amber-500/10 border border-amber-500/30 text-amber-900 dark:text-amber-200 text-xs flex items-start gap-3">
                <AlertTriangle className="w-5 h-5 text-amber-500 dark:text-amber-400 shrink-0 mt-0.5" />
                <div className="space-y-1">
                  <p className="font-bold text-sv-text text-sm">
                    {summary.subscriptionStatus === 'halted'
                      ? 'Subscription Halted – Action Required'
                      : summary.subscriptionStatus === 'pending'
                      ? 'Subscription Payment Pending Retry'
                      : 'Latest Payment Attempt Failed'}
                  </p>
                  <p className="text-amber-800 dark:text-amber-200/90 leading-relaxed">
                    {summary.lastFailureReason ||
                      summary.latestPayment?.failureReason ||
                      'A recurring payment could not be captured. While unresolved, paid download entitlements remain paused on the Free tier (1/day).'}
                  </p>
                  {summary.subscriptionStatus === 'pending' && (
                    <p className="text-amber-700 dark:text-amber-300/80">
                      Razorpay will retry automatically according to your mandate schedule. Once a retry succeeds, your elevated download quota restores automatically.
                    </p>
                  )}
                  {summary.subscriptionStatus === 'halted' && (
                    <p className="text-amber-700 dark:text-amber-300/80">
                      Automatic retries were exhausted. You can select a plan above to start a new recurring subscription.
                    </p>
                  )}
                </div>
              </div>
            )}

            {/* Cancel-At-Cycle-End Notice */}
            {summary.cancelAtCycleEnd && summary.effectiveExpiryDate && (
              <div className="mt-5 p-4 rounded-2xl bg-sv-subtle border border-sv-border text-sv-text-secondary text-xs flex items-start gap-3">
                <Clock className="w-4 h-4 text-amber-500 dark:text-amber-400 shrink-0 mt-0.5" />
                <div>
                  <span className="font-bold text-sv-text block">
                    Scheduled Cancellation Confirmed
                  </span>
                  <span className="text-sv-text-secondary">
                    Your {summary.planName} plan will not auto-renew. You retain full access until{' '}
                    <strong>{formatDate(summary.effectiveExpiryDate)}</strong>, after which your account transitions to Free (1 download/day).
                  </span>
                </div>
              </div>
            )}

            {/* Metrics Grid */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 mt-6">
              {/* Current Plan & Monthly Price */}
              <div className="bg-sv-card border border-sv-border rounded-2xl p-4">
                <span className="text-[11px] font-semibold text-sv-text-muted uppercase tracking-wider block mb-1.5">
                  Current Plan
                </span>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xl font-extrabold text-sv-text">{summary.planName}</span>
                  <span className={`text-[11px] font-semibold px-2.5 py-0.5 rounded-full border ${statusMeta.className}`}>
                    {statusMeta.label}
                  </span>
                </div>
                <p className="text-xs text-sv-text-muted mt-1.5">
                  {summary.monthlyPrice === 0 ? 'Free (₹0 / month)' : `₹${summary.monthlyPrice} / month`}
                </p>
              </div>

              {/* Daily Download Quota */}
              <div className="bg-sv-card border border-sv-border rounded-2xl p-4">
                <span className="text-[11px] font-semibold text-sv-text-muted uppercase tracking-wider block mb-1.5">
                  Daily Download Limit
                </span>
                <div className="flex items-baseline gap-1.5">
                  <span className="text-xl font-extrabold text-sv-text">
                    {summary.isUnlimited ? 'Unlimited' : summary.dailyDownloadLimit}
                  </span>
                  {!summary.isUnlimited && (
                    <span className="text-xs text-sv-text-muted">videos / day</span>
                  )}
                </div>
                <p className="text-xs text-sv-text-muted mt-1.5 flex items-center gap-1">
                  <Download className="w-3.5 h-3.5 text-[#FF3038]" />
                  <span>
                    {summary.isUnlimited
                      ? 'Unlimited quota active'
                      : `${summary.entitlement?.remainingQuota ?? 0} remaining today`}
                  </span>
                </p>
              </div>

              {/* Billing Period / Next Billing Date */}
              <div className="bg-sv-card border border-sv-border rounded-2xl p-4">
                <span className="text-[11px] font-semibold text-sv-text-muted uppercase tracking-wider block mb-1.5">
                  {summary.cancelAtCycleEnd ? 'Paid Access Ends' : 'Next Billing Date'}
                </span>
                <div className="flex items-center gap-1.5 text-sm font-bold text-sv-text mt-0.5">
                  <Calendar className="w-4 h-4 text-[#FF3038] shrink-0" />
                  <span>
                    {summary.cancelAtCycleEnd
                      ? formatShortDate(summary.effectiveExpiryDate)
                      : formatShortDate(summary.nextBillingDate)}
                  </span>
                </div>
                <p className="text-xs text-sv-text-muted mt-1.5">
                  {summary.cancelledAt
                    ? `Cancelled ${formatShortDate(summary.cancelledAt)}`
                    : summary.successfulRenewalCount > 0
                    ? `${summary.successfulRenewalCount} renewal(s) completed`
                    : summary.autoRenew
                    ? 'Auto-renewal enabled'
                    : 'No active auto-renewal'}
                </p>
              </div>

              {/* Latest Payment Status */}
              <div className="bg-sv-card border border-sv-border rounded-2xl p-4">
                <span className="text-[11px] font-semibold text-sv-text-muted uppercase tracking-wider block mb-1.5">
                  Latest Payment
                </span>
                {summary.latestPayment ? (
                  <>
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-base font-bold text-sv-text">
                        ₹{Math.round((summary.latestPayment.amount || 0) / 100)}
                      </span>
                      <span
                        className={`text-[11px] font-semibold px-2.5 py-0.5 rounded-full border capitalize ${
                          PAYMENT_STATUS_STYLES[summary.latestPayment.status] ||
                          PAYMENT_STATUS_STYLES.created
                        }`}
                      >
                        {summary.latestPayment.status}
                      </span>
                    </div>
                    <p className="text-xs text-sv-text-muted mt-1.5 truncate">
                      {formatShortDate(summary.latestPayment.timestamp)}
                      {summary.latestPayment.paymentMethod
                        ? ` • ${summary.latestPayment.paymentMethod.toUpperCase()}`
                        : ''}
                    </p>
                  </>
                ) : (
                  <p className="text-xs text-sv-text-subtle mt-2">No payment transactions recorded yet.</p>
                )}
              </div>
            </div>
          </>
        ) : null}
      </div>

      {/* ─── Subscription & Payment History ─────────────────────────────────── */}
      <div className="bg-sv-surface border border-sv-border rounded-3xl p-6 sm:p-8 shadow-xl">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-5 border-b border-sv-border/60">
          <div>
            <h3 className="text-lg font-bold text-sv-text tracking-tight flex items-center gap-2">
              <Receipt className="w-5 h-5 text-[#FF3038]" />
              <span>Billing & Renewal History</span>
            </h3>
            <p className="text-xs text-sv-text-muted mt-0.5">
              Complete record of subscription charges, renewals, and payment attempts.
            </p>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            {['all', 'captured', 'failed', 'authorized', 'created'].map((st) => (
              <button
                key={st}
                type="button"
                onClick={() => setStatusFilter(st)}
                className={`px-3 py-1.5 rounded-xl text-xs font-semibold capitalize transition-colors cursor-pointer ${
                  statusFilter === st
                    ? 'bg-[#FF3038] text-white'
                    : 'bg-sv-subtle text-sv-text-muted hover:text-sv-text hover:bg-sv-subtle-hover'
                }`}
              >
                {st}
              </button>
            ))}
          </div>
        </div>

        {isLoadingHistory ? (
          <div className="space-y-3 mt-5">
            {[1, 2, 3].map((i) => (
              <div key={i} className="h-14 rounded-xl bg-sv-skeleton animate-pulse border border-sv-border" />
            ))}
          </div>
        ) : historyError ? (
          <div className="mt-5 p-4 rounded-xl bg-rose-500/10 border border-rose-500/30 text-xs text-rose-700 dark:text-rose-300 flex items-center justify-between">
            <span>{historyError}</span>
            <button
              type="button"
              onClick={() => fetchHistory(pagination.page)}
              className="underline text-sv-text font-semibold"
            >
              Retry
            </button>
          </div>
        ) : transactions.length === 0 ? (
          <div className="py-10 text-center">
            <Receipt className="w-8 h-8 text-sv-text-subtle mx-auto mb-2" />
            <p className="text-sm font-semibold text-sv-text-secondary">No Subscription Transactions Found</p>
            <p className="text-xs text-sv-text-subtle mt-1">
              {statusFilter !== 'all'
                ? `No transactions with status '${statusFilter}'.`
                : 'Your subscription charges and monthly renewals will appear here.'}
            </p>
          </div>
        ) : (
          <>
            <div className="overflow-x-auto mt-4">
              <table className="w-full text-left text-xs border-collapse">
                <thead>
                  <tr className="border-b border-sv-border text-sv-text-muted">
                    <th className="py-3 px-3 font-bold uppercase tracking-wider">Plan</th>
                    <th className="py-3 px-3 font-bold uppercase tracking-wider">Type</th>
                    <th className="py-3 px-3 font-bold uppercase tracking-wider">Amount</th>
                    <th className="py-3 px-3 font-bold uppercase tracking-wider">Date (IST)</th>
                    <th className="py-3 px-3 font-bold uppercase tracking-wider">Status</th>
                    <th className="py-3 px-3 font-bold uppercase tracking-wider">Reference / Notes</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-sv-border/50 text-sv-text-secondary">
                  {transactions.map((tx) => (
                    <tr key={tx._id} className="hover:bg-sv-subtle/50 transition-colors">
                      <td className="py-3.5 px-3 font-semibold text-sv-text">
                        {tx.planName}
                      </td>
                      <td className="py-3.5 px-3 capitalize text-sv-text-muted">
                        {tx.transactionType === 'renewal' ? (
                          <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-300">
                            <RotateCcw className="w-3 h-3" />
                            Renewal
                          </span>
                        ) : tx.transactionType === 'retry' ? (
                          <span className="inline-flex items-center gap-1 text-amber-600 dark:text-amber-300">
                            <RefreshCw className="w-3 h-3" />
                            Retry
                          </span>
                        ) : (
                          tx.transactionType || 'Initial'
                        )}
                      </td>
                      <td className="py-3.5 px-3 font-bold text-sv-text">
                        ₹{tx.amountInRupees}
                      </td>
                      <td className="py-3.5 px-3 text-sv-text-muted">
                        {formatDate(tx.paymentDate)}
                      </td>
                      <td className="py-3.5 px-3">
                        <span
                          className={`inline-block text-[11px] font-semibold px-2.5 py-0.5 rounded-full border capitalize ${
                            PAYMENT_STATUS_STYLES[tx.status] || PAYMENT_STATUS_STYLES.created
                          }`}
                        >
                          {tx.status}
                        </span>
                      </td>
                      <td className="py-3.5 px-3 text-sv-text-muted font-mono text-[11px]">
                        {tx.paymentId || tx.subscriptionId || '—'}
                        {tx.failureReason && (
                          <span className="block font-sans text-rose-600 dark:text-rose-400 mt-0.5">
                            {tx.failureReason}
                          </span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {pagination.totalPages > 1 && (
              <div className="flex items-center justify-between pt-4 mt-4 border-t border-sv-border/60 text-xs text-sv-text-muted">
                <span>
                  Page {pagination.page} of {pagination.totalPages} ({pagination.total} records)
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={!pagination.hasPrev}
                    onClick={() => fetchHistory(pagination.page - 1)}
                    className="p-1.5 rounded-lg bg-sv-subtle hover:bg-sv-subtle-hover disabled:opacity-40 cursor-pointer"
                    aria-label="Previous page"
                  >
                    <ChevronLeft className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    disabled={!pagination.hasNext}
                    onClick={() => fetchHistory(pagination.page + 1)}
                    className="p-1.5 rounded-lg bg-sv-subtle hover:bg-sv-subtle-hover disabled:opacity-40 cursor-pointer"
                    aria-label="Next page"
                  >
                    <ChevronRight className="w-4 h-4" />
                  </button>
                </div>
              </div>
            )}
          </>
        )}
      </div>

      {/* ─── Cancel Subscription Confirmation Modal ─────────────────────────── */}
      {showCancelModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 dark:bg-black/80 backdrop-blur-sm animate-fade-in">
          <div className="w-full max-w-md bg-sv-elevated border border-sv-border rounded-3xl p-6 shadow-2xl">
            <div className="flex items-center justify-between pb-4 border-b border-sv-border">
              <h4 className="text-base font-bold text-sv-text flex items-center gap-2">
                <XCircle className="w-5 h-5 text-rose-500 dark:text-rose-400" />
                <span>Cancel {summary?.planName} Subscription</span>
              </h4>
              <button
                type="button"
                onClick={() => !isCancelling && setShowCancelModal(false)}
                className="p-1.5 rounded-full text-sv-text-muted hover:text-sv-text hover:bg-sv-subtle"
                aria-label="Close modal"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="py-5 space-y-4 text-xs">
              <p className="text-sv-text-secondary leading-relaxed">
                Choose how you want to end your recurring monthly subscription:
              </p>

              <div className="space-y-2.5">
                {summary?.activeSubscription && (
                  <label
                    className={`flex items-start gap-3 p-3.5 rounded-2xl border cursor-pointer transition-colors ${
                      cancelMode === 'cycle_end'
                        ? 'bg-[#FF3038]/10 border-[#FF3038]/50 text-sv-text'
                        : 'bg-sv-card border-sv-border text-sv-text-secondary'
                    }`}
                  >
                    <input
                      type="radio"
                      name="cancelMode"
                      value="cycle_end"
                      checked={cancelMode === 'cycle_end'}
                      onChange={() => setCancelMode('cycle_end')}
                      className="mt-0.5 accent-[#FF3038]"
                    />
                    <div>
                      <span className="font-bold block">Cancel at end of billing period (Recommended)</span>
                      <span className="text-sv-text-muted mt-0.5 block">
                        Keep full {summary.planName} downloads until{' '}
                        {formatShortDate(summary.currentPeriodEnd || summary.effectiveExpiryDate)}, with no future renewals.
                      </span>
                    </div>
                  </label>
                )}

                <label
                  className={`flex items-start gap-3 p-3.5 rounded-2xl border cursor-pointer transition-colors ${
                    cancelMode === 'immediate'
                      ? 'bg-rose-500/10 border-rose-500/50 text-sv-text'
                      : 'bg-sv-card border-sv-border text-sv-text-secondary'
                  }`}
                >
                  <input
                    type="radio"
                    name="cancelMode"
                    value="immediate"
                    checked={cancelMode === 'immediate'}
                    onChange={() => setCancelMode('immediate')}
                    className="mt-0.5 accent-[#FF3038]"
                  />
                  <div>
                    <span className="font-bold block">Cancel immediately</span>
                    <span className="text-sv-text-muted mt-0.5 block">
                      Ends your paid subscription right away and reverts your account to Free (1 download/day).
                    </span>
                  </div>
                </label>
              </div>

              <div>
                <label className="block text-sv-text-muted font-medium mb-1.5">
                  Optional reason
                </label>
                <input
                  type="text"
                  value={cancelReason}
                  onChange={(e) => setCancelReason(e.target.value)}
                  maxLength={200}
                  placeholder="e.g., Taking a break from offline downloads"
                  className="w-full px-3.5 py-2 rounded-xl bg-sv-input border border-sv-border text-sv-text placeholder-sv-text-subtle focus:outline-none focus:border-[#FF3038]"
                />
              </div>
            </div>

            <div className="pt-4 border-t border-sv-border flex items-center justify-end gap-2.5">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={isCancelling}
                onClick={() => setShowCancelModal(false)}
              >
                Keep Subscription
              </Button>
              <Button
                type="button"
                variant="danger"
                size="sm"
                isLoading={isCancelling}
                disabled={isCancelling}
                onClick={handleConfirmCancel}
              >
                {isCancelling ? 'Cancelling...' : 'Confirm Cancellation'}
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
