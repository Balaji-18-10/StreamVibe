import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Download,
  Sparkles,
  RefreshCw,
  Clock,
  ShieldCheck,
  CheckCircle2,
  AlertCircle,
  Zap,
  ArrowUpRight,
  CreditCard,
} from 'lucide-react';
import Badge from '../ui/Badge.jsx';
import SubscriptionPlansModal from '../subscription/SubscriptionPlansModal.jsx';

export default function SubscriptionQuotaDashboard({
  quota,
  entitlement,
  isLoading,
  onRefresh,
}) {
  const [isPlansModalOpen, setIsPlansModalOpen] = useState(false);
  const plan = quota?.subscriptionPlan || entitlement?.plan || 'free';
  const planName = quota?.planName || entitlement?.planName || 'Free';
  const isUnlimited = Boolean(quota?.isUnlimited ?? entitlement?.isUnlimited);
  const dailyLimit = quota?.dailyLimit ?? entitlement?.dailyLimit ?? (isUnlimited ? null : 1);
  const usedCount = quota?.usedCount ?? entitlement?.usedCount ?? 0;
  const reservedCount = quota?.reservedCount ?? entitlement?.reservedCount ?? 0;
  const remainingCount = isUnlimited
    ? 'Unlimited'
    : (quota?.remainingCount ?? entitlement?.remainingQuota ?? 0);

  // Format next reset timestamp in Asia/Kolkata
  const resetAtRaw = quota?.resetAt || entitlement?.resetAt;
  let formattedReset = 'Midnight IST (00:00)';
  if (resetAtRaw) {
    try {
      const resetDate = new Date(resetAtRaw);
      formattedReset = new Intl.DateTimeFormat('en-IN', {
        timeZone: 'Asia/Kolkata',
        hour: 'numeric',
        minute: '2-digit',
        hour12: true,
        day: 'numeric',
        month: 'short',
      }).format(resetDate);
    } catch {
      formattedReset = 'Midnight IST';
    }
  }

  // Calculate percentage for progress bar
  let usedPercent = 0;
  if (!isUnlimited && dailyLimit && dailyLimit > 0) {
    usedPercent = Math.min(100, Math.round(((usedCount + reservedCount) / dailyLimit) * 100));
  }

  // Plan styling configurations
  const planThemes = {
    free: {
      badgeColor: 'bg-zinc-800 text-zinc-300 border-zinc-700',
      accentColor: 'text-zinc-300',
      progressBg: 'bg-zinc-500',
      label: 'Free Tier',
      limitText: '1 video / day',
    },
    bronze: {
      badgeColor: 'bg-amber-950/60 text-amber-300 border-amber-800/80',
      accentColor: 'text-amber-400',
      progressBg: 'bg-amber-600',
      label: 'Bronze Plan',
      limitText: '10 videos / day',
    },
    silver: {
      badgeColor: 'bg-slate-800 text-slate-200 border-slate-600',
      accentColor: 'text-slate-200',
      progressBg: 'bg-slate-400',
      label: 'Silver Plan',
      limitText: '50 videos / day',
    },
    gold: {
      badgeColor: 'bg-yellow-500/10 text-yellow-300 border-yellow-500/30',
      accentColor: 'text-yellow-400',
      progressBg: 'bg-gradient-to-r from-yellow-500 to-amber-400',
      label: 'Gold Plan',
      limitText: 'Unlimited videos / day',
    },
  };

  const theme = planThemes[plan] || planThemes.free;

  return (
    <div className="bg-[#17171D] border border-[#23232C] rounded-2xl p-5 md:p-6 mb-8 shadow-xl shadow-black/40">
      {/* Header bar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-5 border-b border-white/5">
        <div className="flex items-center gap-3.5">
          <div className="w-11 h-11 rounded-xl bg-[#FF3038]/10 border border-[#FF3038]/20 flex items-center justify-center text-[#FF3038]">
            <Download className="w-5 h-5" />
          </div>
          <div>
            <div className="flex items-center gap-2.5">
              <h2 className="text-lg md:text-xl font-bold text-white tracking-tight">
                Daily Download Quota
              </h2>
              <span
                className={`text-[11px] font-semibold px-2.5 py-0.5 rounded-full border ${theme.badgeColor}`}
              >
                {theme.label}
              </span>
            </div>
            <p className="text-xs text-[#A1A1AA] mt-0.5">
              Resets every midnight at 00:00:00 in Asia/Kolkata (IST)
            </p>
          </div>
        </div>

        {/* Action buttons */}
        <div className="flex items-center gap-2 self-start sm:self-auto">
          <button
            type="button"
            onClick={() => setIsPlansModalOpen(true)}
            className="flex items-center gap-1.5 text-xs font-semibold text-white bg-[#FF3038] hover:bg-[#E0222A] px-3.5 py-1.5 rounded-xl transition-all cursor-pointer shadow-md shadow-[#FF3038]/20"
            title="View Subscription Plans"
          >
            <Sparkles className="w-3.5 h-3.5" />
            <span>{plan === 'free' ? 'Upgrade Plan' : 'Change Plan'}</span>
          </button>

          <button
            type="button"
            onClick={onRefresh}
            disabled={isLoading}
            className="flex items-center gap-1.5 text-xs font-medium text-zinc-400 hover:text-white bg-white/5 hover:bg-white/10 px-3 py-1.5 rounded-xl border border-white/5 transition-all cursor-pointer disabled:opacity-50"
            title="Refresh download quota"
            aria-label="Refresh download quota"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? 'animate-spin text-[#FF3038]' : ''}`} />
            <span>{isLoading ? 'Checking...' : 'Refresh'}</span>
          </button>
        </div>
      </div>

      {/* Metrics Grid */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3 md:gap-4 my-5">
        {/* Remaining Metric */}
        <div className="bg-[#0B0B0F]/70 border border-[#23232C] rounded-xl p-3.5">
          <span className="text-[11px] font-medium text-[#A1A1AA] uppercase tracking-wider block mb-1">
            Remaining Today
          </span>
          <div className="flex items-baseline gap-1.5">
            <span
              className={`text-2xl md:text-3xl font-extrabold tracking-tight ${
                isUnlimited ? 'text-yellow-400' : remainingCount > 0 ? 'text-white' : 'text-red-400'
              }`}
            >
              {remainingCount}
            </span>
            {!isUnlimited && dailyLimit && (
              <span className="text-xs text-zinc-500 font-medium">/ {dailyLimit}</span>
            )}
          </div>
        </div>

        {/* Used Metric */}
        <div className="bg-[#0B0B0F]/70 border border-[#23232C] rounded-xl p-3.5">
          <span className="text-[11px] font-medium text-[#A1A1AA] uppercase tracking-wider block mb-1">
            Downloaded Today
          </span>
          <div className="flex items-baseline gap-1.5">
            <span className="text-2xl md:text-3xl font-extrabold text-white tracking-tight">
              {usedCount}
            </span>
            <span className="text-xs text-zinc-500 font-medium">videos</span>
          </div>
        </div>

        {/* Reserved / In-Flight Metric */}
        <div className="bg-[#0B0B0F]/70 border border-[#23232C] rounded-xl p-3.5">
          <span className="text-[11px] font-medium text-[#A1A1AA] uppercase tracking-wider block mb-1">
            In-Flight / Reserved
          </span>
          <div className="flex items-baseline gap-1.5">
            <span className="text-2xl md:text-3xl font-extrabold text-white tracking-tight">
              {reservedCount}
            </span>
            <span className="text-xs text-zinc-500 font-medium">slots</span>
          </div>
        </div>

        {/* Daily Limit & Reset Info */}
        <div className="bg-[#0B0B0F]/70 border border-[#23232C] rounded-xl p-3.5">
          <span className="text-[11px] font-medium text-[#A1A1AA] uppercase tracking-wider block mb-1">
            Next Reset
          </span>
          <div className="flex items-center gap-1.5 mt-1">
            <Clock className="w-4 h-4 text-[#FF3038] shrink-0" />
            <span className="text-xs md:text-sm font-semibold text-zinc-200 truncate">
              {formattedReset}
            </span>
          </div>
        </div>
      </div>

      {/* Progress Bar & Status message */}
      <div className="mt-4 pt-3 border-t border-white/5">
        <div className="flex items-center justify-between text-xs text-[#A1A1AA] mb-2">
          <span>Daily Allowance Utilization</span>
          <span className="font-semibold text-zinc-300">
            {isUnlimited ? 'Unlimited Active' : `${usedPercent}% Used`}
          </span>
        </div>
        <div className="w-full h-2 rounded-full bg-zinc-800/80 overflow-hidden">
          <div
            className={`h-full transition-all duration-500 ease-out ${
              isUnlimited ? 'w-full ' + theme.progressBg : theme.progressBg
            }`}
            style={{ width: isUnlimited ? '100%' : `${usedPercent}%` }}
          />
        </div>

        {/* Subscription Plan Contextual Help Note */}
        <div className="mt-3 flex items-center justify-between flex-wrap gap-2 text-xs text-zinc-400">
          <div className="flex items-center gap-1.5">
            <ShieldCheck className="w-3.5 h-3.5 text-zinc-500" />
            <span>
              Plan limit: <strong className="text-zinc-300">{theme.limitText}</strong>. Downloads of the same video within 24h are free.
            </span>
          </div>
          {plan === 'free' ? (
            <button
              type="button"
              onClick={() => setIsPlansModalOpen(true)}
              className="text-[#FF3038] hover:text-[#FF5259] font-medium flex items-center gap-1 transition-colors cursor-pointer"
            >
              <span>Need more downloads? Upgrade to Bronze, Silver, or Gold</span>
              <ArrowUpRight className="w-3.5 h-3.5" />
            </button>
          ) : (
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() => setIsPlansModalOpen(true)}
                className="text-zinc-400 hover:text-white font-medium flex items-center gap-1 transition-colors cursor-pointer"
              >
                <span>Change plan</span>
                <ArrowUpRight className="w-3.5 h-3.5" />
              </button>
              <span className="text-zinc-700">•</span>
              <Link
                to="/plans#manage"
                className="text-[#FF3038] hover:text-[#FF5259] font-medium flex items-center gap-1 transition-colors"
              >
                <CreditCard className="w-3.5 h-3.5" />
                <span>Manage subscription & billing</span>
              </Link>
            </div>
          )}
        </div>
      </div>

      {/* Subscription Plans Modal */}
      <SubscriptionPlansModal
        isOpen={isPlansModalOpen}
        onClose={() => setIsPlansModalOpen(false)}
        currentPlan={plan}
        onSubscriptionUpdated={onRefresh}
      />
    </div>
  );
}
