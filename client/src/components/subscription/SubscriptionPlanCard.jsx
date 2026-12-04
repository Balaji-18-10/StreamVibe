import React from 'react';
import { Check, Sparkles, Zap, ShieldCheck, Crown, ArrowRight } from 'lucide-react';
import Button from '../ui/Button.jsx';

/**
 * Single Subscription Plan Card Component
 * Displays plan details, pricing, daily download quota, features, and action buttons.
 */
export default function SubscriptionPlanCard({
  plan,
  isCurrentPlan = false,
  isProcessing = false,
  isSelectedForCheckout = false,
  onSelectPlan,
}) {
  const isPaid = plan.id !== 'free';

  const planIcons = {
    free: ShieldCheck,
    bronze: Zap,
    silver: Sparkles,
    gold: Crown,
  };

  const PlanIcon = planIcons[plan.id] || Sparkles;

  const cardBorderClass = isCurrentPlan
    ? 'border-emerald-500/60 ring-1 ring-emerald-500/40 bg-[#161B18]'
    : plan.isPopular
    ? 'border-[#FF3038]/60 ring-1 ring-[#FF3038]/30 bg-[#1A1517]'
    : 'border-[#23232C] bg-[#17171D] hover:border-[#32323E]';

  return (
    <div
      className={`relative rounded-2xl p-6 flex flex-col justify-between transition-all duration-300 shadow-xl shadow-black/40 ${cardBorderClass} ${
        plan.colorScheme.highlightGlow
      }`}
    >
      {/* Popular or Current Badge */}
      {isCurrentPlan ? (
        <div className="absolute -top-3 left-1/2 -translate-x-1/2 bg-emerald-500 text-black text-[11px] font-bold px-3 py-0.5 rounded-full uppercase tracking-wider shadow-md">
          Current Plan
        </div>
      ) : plan.isPopular ? (
        <div className="absolute -top-3 left-1/2 -translate-x-1/2 bg-[#FF3038] text-white text-[11px] font-bold px-3 py-0.5 rounded-full uppercase tracking-wider shadow-md">
          {plan.badgeText}
        </div>
      ) : null}

      <div>
        {/* Plan Header */}
        <div className="flex items-center justify-between mb-4">
          <div className="flex items-center gap-2.5">
            <div
              className={`w-9 h-9 rounded-xl flex items-center justify-center border ${
                plan.id === 'gold'
                  ? 'bg-yellow-500/10 border-yellow-500/30 text-yellow-400'
                  : plan.id === 'silver'
                  ? 'bg-slate-700/30 border-slate-500/40 text-slate-200'
                  : plan.id === 'bronze'
                  ? 'bg-amber-950/60 border-amber-800/80 text-amber-400'
                  : 'bg-zinc-800 border-zinc-700 text-zinc-400'
              }`}
            >
              <PlanIcon className="w-4 h-4" />
            </div>
            <div>
              <h3 className="text-lg font-bold text-white tracking-tight">{plan.displayName}</h3>
              <span className="text-[11px] text-zinc-400 font-medium">{plan.tagline}</span>
            </div>
          </div>
        </div>

        {/* Pricing Display */}
        <div className="my-5 pb-5 border-b border-white/5">
          <div className="flex items-baseline gap-1.5">
            <span className="text-3xl md:text-4xl font-extrabold text-white tracking-tight">
              {plan.price === 0 ? '₹0' : `₹${plan.price}`}
            </span>
            <span className="text-xs font-semibold text-zinc-400 uppercase tracking-wider">
              / month
            </span>
          </div>
          <p className="text-xs text-zinc-400 mt-1">{plan.description}</p>
        </div>

        {/* Daily Download Quota Highlight Box */}
        <div
          className={`p-3.5 rounded-xl border mb-6 flex items-center justify-between ${
            plan.id === 'gold'
              ? 'bg-yellow-500/5 border-yellow-500/20 text-yellow-300'
              : plan.id === 'silver'
              ? 'bg-slate-800/40 border-slate-600/40 text-slate-200'
              : plan.id === 'bronze'
              ? 'bg-amber-950/30 border-amber-800/40 text-amber-300'
              : 'bg-zinc-800/40 border-zinc-700/50 text-zinc-300'
          }`}
        >
          <div>
            <span className="text-[10px] font-bold uppercase tracking-wider block opacity-75">
              Daily Download Allowance
            </span>
            <span className="text-sm font-extrabold tracking-tight">
              {plan.isUnlimited ? 'Unlimited Videos / Day' : `${plan.dailyLimit} Video${plan.dailyLimit > 1 ? 's' : ''} / Day`}
            </span>
          </div>
          <PlanIcon className="w-5 h-5 opacity-80 shrink-0" />
        </div>

        {/* Feature List */}
        <div className="space-y-2.5 mb-6">
          <span className="text-[11px] font-semibold text-zinc-500 uppercase tracking-wider block">
            What's included:
          </span>
          {plan.features.map((feature, idx) => (
            <div key={idx} className="flex items-start gap-2.5 text-xs text-zinc-300">
              <Check className="w-3.5 h-3.5 text-emerald-400 shrink-0 mt-0.5" />
              <span>{feature}</span>
            </div>
          ))}
        </div>
      </div>

      {/* Action Button */}
      <div className="pt-4 border-t border-white/5">
        {isCurrentPlan ? (
          <button
            type="button"
            disabled
            className="w-full py-2.5 px-4 rounded-xl text-xs font-semibold bg-emerald-500/10 border border-emerald-500/30 text-emerald-400 cursor-default flex items-center justify-center gap-1.5"
          >
            <ShieldCheck className="w-4 h-4" />
            <span>Active Plan</span>
          </button>
        ) : !isPaid ? (
          <button
            type="button"
            disabled
            className="w-full py-2.5 px-4 rounded-xl text-xs font-semibold bg-zinc-800/60 border border-zinc-700/50 text-zinc-400 cursor-default flex items-center justify-center gap-1.5"
          >
            <span>Included by Default</span>
          </button>
        ) : (
          <Button
            type="button"
            variant={plan.colorScheme.buttonVariant || 'primary'}
            size="md"
            className="w-full font-semibold"
            disabled={isProcessing}
            isLoading={isProcessing && isSelectedForCheckout}
            onClick={() => onSelectPlan(plan.id)}
            rightIcon={!isProcessing ? ArrowRight : undefined}
          >
            {isProcessing && isSelectedForCheckout
              ? 'Opening Checkout...'
              : `Subscribe for ₹${plan.price}/mo`}
          </Button>
        )}
      </div>
    </div>
  );
}
