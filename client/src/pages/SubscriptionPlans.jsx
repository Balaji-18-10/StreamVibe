import React, { useState, useEffect, useCallback } from 'react';
import { Link } from 'react-router-dom';
import {
  HelpCircle,
  Check,
  ChevronDown,
  ArrowLeft,
} from 'lucide-react';
import SubscriptionPlansModal from '../components/subscription/SubscriptionPlansModal.jsx';
import SubscriptionManagementPanel from '../components/subscription/SubscriptionManagementPanel.jsx';
import { userSubscriptionService } from '../services/index.js';
import { useAuthStore } from '../store/authStore.js';

export default function SubscriptionPlans() {
  const { user, isAuthenticated } = useAuthStore();
  const [openFaq, setOpenFaq] = useState(null);
  const [activePlan, setActivePlan] = useState(user?.subscriptionPlan || 'free');

  const fetchCurrentSubscription = useCallback(async () => {
    if (!isAuthenticated) {
      setActivePlan('free');
      return;
    }
    try {
      const res = await userSubscriptionService.getMySubscription();
      if (res.data?.success && res.data?.data?.currentPlan) {
        setActivePlan(res.data.data.currentPlan);
      }
    } catch {
      // Keep fallback tier safely
    }
  }, [isAuthenticated]);

  useEffect(() => {
    fetchCurrentSubscription();
  }, [fetchCurrentSubscription]);

  const faqs = [
    {
      q: 'When does my daily download quota reset?',
      a: 'All daily download limits reset every midnight at 00:00:00 Indian Standard Time (Asia/Kolkata timezone).',
    },
    {
      q: 'What happens if I download the same video multiple times?',
      a: 'StreamVibe includes a 24-hour redownload grace window. Downloading the same video again within 24 hours is completely free and does not consume your daily quota.',
    },
    {
      q: 'How does recurring monthly billing work?',
      a: 'When you subscribe to Bronze, Silver, or Gold, your subscription will renew every month automatically via Razorpay. You can cancel your subscription at any time without fees.',
    },
    {
      q: 'Can I use my subscription on multiple devices?',
      a: 'Yes! StreamVibe lets you download on your computer, tablet, and mobile devices under the same authenticated account.',
    },
    {
      q: 'Why does my subscription status say "Verification Pending"?',
      a: 'To guarantee bank-grade payment security, subscriptions remain in pending verification until Razorpay confirms successful authorization. Your elevated quota is unlocked automatically as soon as confirmation is recorded.',
    },
  ];

  return (
    <div className="min-h-screen bg-[#0B0B0F] py-8 px-4 sm:px-6 lg:px-8">
      <div className="max-w-7xl mx-auto">
        {/* Navigation back link */}
        <div className="mb-6">
          <Link
            to="/downloads"
            className="inline-flex items-center gap-2 text-xs font-semibold text-zinc-400 hover:text-white transition-colors"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>Back to Downloads</span>
          </Link>
        </div>

        {/* Pricing Cards Section */}
        <div className="bg-[#121217] border border-[#23232C] rounded-3xl p-6 sm:p-10 shadow-2xl mb-12">
          <SubscriptionPlansModal
            isModal={false}
            currentPlan={activePlan}
            onSubscriptionUpdated={fetchCurrentSubscription}
          />
        </div>

        {/* Subscription Dashboard, Cancellation & Payment History */}
        <SubscriptionManagementPanel onSubscriptionUpdated={fetchCurrentSubscription} />

        {/* Comparison Table Section */}
        <div className="bg-[#121217] border border-[#23232C] rounded-3xl p-6 sm:p-10 shadow-xl mb-12">
          <h3 className="text-xl font-bold text-white tracking-tight mb-2 text-center">
            Plan Comparison
          </h3>
          <p className="text-xs text-zinc-400 text-center mb-8">
            Detailed breakdown of features across all StreamVibe tiers.
          </p>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs border-collapse">
              <thead>
                <tr className="border-b border-white/10 text-zinc-400">
                  <th className="py-3 px-4 font-bold uppercase tracking-wider">Feature</th>
                  <th className="py-3 px-4 font-bold uppercase tracking-wider text-center">Free (₹0)</th>
                  <th className="py-3 px-4 font-bold uppercase tracking-wider text-center text-amber-400">Bronze (₹99)</th>
                  <th className="py-3 px-4 font-bold uppercase tracking-wider text-center text-slate-200">Silver (₹199)</th>
                  <th className="py-3 px-4 font-bold uppercase tracking-wider text-center text-yellow-400">Gold (₹299)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/5 text-zinc-300">
                <tr>
                  <td className="py-3.5 px-4 font-medium">Daily Download Allowance</td>
                  <td className="py-3.5 px-4 text-center">1 video/day</td>
                  <td className="py-3.5 px-4 text-center font-bold text-amber-300">10 videos/day</td>
                  <td className="py-3.5 px-4 text-center font-bold text-slate-200">50 videos/day</td>
                  <td className="py-3.5 px-4 text-center font-bold text-yellow-400">Unlimited</td>
                </tr>
                <tr>
                  <td className="py-3.5 px-4 font-medium">Download Resolution</td>
                  <td className="py-3.5 px-4 text-center">Up to 720p</td>
                  <td className="py-3.5 px-4 text-center">1080p Full HD</td>
                  <td className="py-3.5 px-4 text-center">1080p & 4K</td>
                  <td className="py-3.5 px-4 text-center">4K Ultra HD & HDR</td>
                </tr>
                <tr>
                  <td className="py-3.5 px-4 font-medium">Resume Interrupted Downloads</td>
                  <td className="py-3.5 px-4 text-center">Basic</td>
                  <td className="py-3.5 px-4 text-center"><Check className="w-4 h-4 text-emerald-400 mx-auto" /></td>
                  <td className="py-3.5 px-4 text-center"><Check className="w-4 h-4 text-emerald-400 mx-auto" /></td>
                  <td className="py-3.5 px-4 text-center"><Check className="w-4 h-4 text-emerald-400 mx-auto" /></td>
                </tr>
                <tr>
                  <td className="py-3.5 px-4 font-medium">Multi-Range Accelerated Download</td>
                  <td className="py-3.5 px-4 text-center text-zinc-600">—</td>
                  <td className="py-3.5 px-4 text-center text-zinc-600">—</td>
                  <td className="py-3.5 px-4 text-center"><Check className="w-4 h-4 text-emerald-400 mx-auto" /></td>
                  <td className="py-3.5 px-4 text-center"><Check className="w-4 h-4 text-emerald-400 mx-auto" /></td>
                </tr>
                <tr>
                  <td className="py-3.5 px-4 font-medium">Billing Frequency</td>
                  <td className="py-3.5 px-4 text-center">Never</td>
                  <td className="py-3.5 px-4 text-center">Monthly</td>
                  <td className="py-3.5 px-4 text-center">Monthly</td>
                  <td className="py-3.5 px-4 text-center">Monthly</td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>

        {/* FAQs */}
        <div className="bg-[#121217] border border-[#23232C] rounded-3xl p-6 sm:p-10 shadow-xl">
          <div className="flex items-center gap-2 mb-6">
            <HelpCircle className="w-5 h-5 text-[#FF3038]" />
            <h3 className="text-xl font-bold text-white tracking-tight">Frequently Asked Questions</h3>
          </div>

          <div className="space-y-3">
            {faqs.map((faq, idx) => {
              const isOpen = openFaq === idx;
              return (
                <div
                  key={idx}
                  className="border border-white/5 rounded-2xl overflow-hidden bg-white/[0.02]"
                >
                  <button
                    type="button"
                    onClick={() => setOpenFaq(isOpen ? null : idx)}
                    className="w-full py-4 px-5 text-left text-sm font-semibold text-white flex items-center justify-between gap-4 hover:bg-white/[0.04] transition-colors"
                  >
                    <span>{faq.q}</span>
                    <ChevronDown
                      className={`w-4 h-4 text-zinc-400 transition-transform ${
                        isOpen ? 'rotate-180 text-white' : ''
                      }`}
                    />
                  </button>
                  {isOpen && (
                    <div className="px-5 pb-4 text-xs text-zinc-400 leading-relaxed border-t border-white/5 pt-3">
                      {faq.a}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
