import React, { useEffect, useRef, useState } from 'react';
import {
  ShieldCheck,
  Mail,
  Clock,
  RefreshCw,
  AlertCircle,
  ArrowLeft,
  CheckCircle2,
  X,
} from 'lucide-react';
import Button from '../ui/Button.jsx';

function formatCountdown(totalSeconds) {
  const safe = Math.max(0, Math.floor(Number(totalSeconds) || 0));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

/**
 * Dedicated modal for Smart Login Email OTP verification.
 * Challenge state stays in memory only and OTP validation happens strictly on the backend.
 */
export default function OtpVerificationModal({
  challenge,
  isVerifying = false,
  isResending = false,
  errorMessage = '',
  onVerify,
  onResend,
  onCancel,
}) {
  const [otp, setOtp] = useState('');
  const [trustDevice, setTrustDevice] = useState(false);
  const [localError, setLocalError] = useState('');
  const [infoMessage, setInfoMessage] = useState('');
  const [cooldownSeconds, setCooldownSeconds] = useState(() =>
    Math.max(0, Number(challenge?.resendCooldownSeconds) || 60)
  );
  const [expirySeconds, setExpirySeconds] = useState(() =>
    Math.max(0, Math.floor(((challenge?.expiresAtMs || Date.now() + 600000) - Date.now()) / 1000))
  );
  const [maxResendsReached, setMaxResendsReached] = useState(false);

  const inputRef = useRef(null);
  const hasChallenge = Boolean(challenge);
  const challengeToken = challenge?.challengeToken;
  const challengeReceivedAt = challenge?.receivedAt;
  const challengeCooldown = challenge?.resendCooldownSeconds;
  const challengeExpiresAtMs = challenge?.expiresAtMs;

  // Synchronize countdown timers whenever challenge refreshes (initial or resend)
  useEffect(() => {
    if (!hasChallenge) return;
    setOtp('');
    setLocalError('');
    setMaxResendsReached(false);
    setCooldownSeconds(Math.max(0, Number(challengeCooldown) || 60));
    setExpirySeconds(
      Math.max(0, Math.floor(((challengeExpiresAtMs || Date.now() + 600000) - Date.now()) / 1000))
    );
  }, [hasChallenge, challengeToken, challengeReceivedAt, challengeCooldown, challengeExpiresAtMs]);

  useEffect(() => {
    if (!hasChallenge) return undefined;
    const timer = window.setInterval(() => {
      setCooldownSeconds((prev) => (prev > 0 ? prev - 1 : 0));
      setExpirySeconds(() =>
        Math.max(0, Math.floor(((challengeExpiresAtMs || Date.now()) - Date.now()) / 1000))
      );
    }, 1000);
    return () => window.clearInterval(timer);
  }, [hasChallenge, challengeExpiresAtMs]);

  useEffect(() => {
    if (hasChallenge && inputRef.current) {
      inputRef.current.focus();
    }
  }, [hasChallenge, challengeToken]);

  useEffect(() => {
    if (!challenge) return undefined;
    const handleKeyDown = (e) => {
      if (e.key === 'Escape' && !isVerifying && !isResending) {
        onCancel?.();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [challenge, isVerifying, isResending, onCancel]);

  if (!challenge) return null;

  const isExpired = expirySeconds <= 0;
  const isChallengeBlocked = Boolean(challenge.challengeTerminal || isExpired);
  const combinedError = localError || errorMessage;

  const handleOtpChange = (e) => {
    const digitsOnly = e.target.value.replace(/\D/g, '').slice(0, 6);
    setOtp(digitsOnly);
    if (localError) setLocalError('');
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (isVerifying || isChallengeBlocked) return;

    const clean = otp.replace(/\D/g, '');
    if (clean.length !== 6) {
      setLocalError('Please enter the full 6-digit verification code.');
      return;
    }

    setLocalError('');
    setInfoMessage('');
    await onVerify?.({ otp: clean, trustDevice });
  };

  const handleResend = async () => {
    if (isResending || isVerifying || cooldownSeconds > 0 || maxResendsReached || isExpired) {
      return;
    }

    setLocalError('');
    setInfoMessage('');
    const result = await onResend?.();
    if (result?.success) {
      setOtp('');
      setCooldownSeconds(Math.max(0, Number(result.resendCooldownSeconds) || 60));
      setInfoMessage(result.message || 'A new verification code has been sent to your email.');
      inputRef.current?.focus();
    } else if (result) {
      if (result.retryAfterSeconds > 0) {
        setCooldownSeconds(result.retryAfterSeconds);
      }
      if (result.code === 'OTP_MAX_RESENDS') {
        setMaxResendsReached(true);
      }
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/65 dark:bg-black/80 backdrop-blur-md animate-fade-in"
      role="dialog"
      aria-modal="true"
      aria-labelledby="otp-modal-title"
    >
      <div className="relative w-full max-w-md bg-sv-elevated border border-sv-border rounded-3xl p-6 sm:p-8 shadow-2xl shadow-black/25 dark:shadow-black/85">
        <button
          type="button"
          onClick={() => !isVerifying && !isResending && onCancel?.()}
          disabled={isVerifying || isResending}
          aria-label="Close verification dialog"
          className="absolute right-4 top-4 p-2 rounded-xl text-sv-text-muted hover:text-sv-text hover:bg-sv-subtle transition-colors disabled:opacity-50"
        >
          <X className="w-4 h-4" />
        </button>

        {/* Header */}
        <div className="text-center mb-6">
          <div className="w-12 h-12 rounded-2xl bg-[#FF3038]/12 border border-[#FF3038]/30 text-[#FF3038] flex items-center justify-center mx-auto mb-3.5 shadow-sm">
            <ShieldCheck className="w-6 h-6" />
          </div>
          <h2 id="otp-modal-title" className="text-xl font-bold text-sv-text tracking-tight">
            Security Verification Required
          </h2>
          <p className="text-xs text-sv-text-muted mt-1.5 leading-relaxed">
            We noticed a sign-in from a new device, browser, or location. Enter the 6-digit code sent to:
          </p>
          {challenge.maskedDestination && (
            <div className="mt-2.5 inline-flex items-center gap-2 px-3 py-1.5 rounded-full bg-sv-subtle border border-sv-border text-xs font-semibold text-sv-text">
              <Mail className="w-3.5 h-3.5 text-[#FF3038] shrink-0" />
              <span>{challenge.maskedDestination}</span>
            </div>
          )}
        </div>

        {/* Expiry Status Bar */}
        <div className="mb-5 px-3.5 py-2.5 rounded-2xl bg-sv-surface-secondary border border-sv-border/80 flex items-center justify-between text-xs">
          <span className="flex items-center gap-1.5 text-sv-text-muted">
            <Clock className="w-3.5 h-3.5 text-[#FF3038]" />
            <span>{isExpired ? 'Code status' : 'Code expires in'}</span>
          </span>
          <span
            className={`font-mono font-semibold ${
              isExpired || expirySeconds <= 60
                ? 'text-red-600 dark:text-red-400'
                : 'text-sv-text'
            }`}
          >
            {isExpired ? 'Expired' : formatCountdown(expirySeconds)}
          </span>
        </div>

        {/* Info Banner */}
        {infoMessage && !combinedError && (
          <div
            role="status"
            className="mb-4 p-3 rounded-2xl bg-emerald-500/10 border border-emerald-500/25 flex items-start gap-2.5 text-xs text-emerald-700 dark:text-emerald-300 font-medium"
          >
            <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{infoMessage}</span>
          </div>
        )}

        {/* Error Banner */}
        {(combinedError || isExpired) && (
          <div
            role="alert"
            className="mb-4 p-3 rounded-2xl bg-red-500/10 border border-red-500/25 flex items-start gap-2.5 text-xs text-red-700 dark:text-red-300 font-medium"
          >
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>
              {combinedError || 'This verification code has expired. Please return and sign in again.'}
            </span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-1.5">
            <label
              htmlFor="otp-code-input"
              className="block text-xs font-semibold text-sv-text-secondary uppercase tracking-wider text-center"
            >
              6-Digit Verification Code
            </label>
            <input
              ref={inputRef}
              id="otp-code-input"
              name="otp"
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              placeholder="000000"
              value={otp}
              onChange={handleOtpChange}
              disabled={isVerifying || isChallengeBlocked}
              aria-describedby="otp-helper-text"
              className="w-full bg-sv-input border border-sv-border focus:border-[#FF3038] focus:ring-1 focus:ring-[#FF3038] text-sv-text placeholder-sv-text-subtle/60 font-mono text-2xl font-bold tracking-[0.55em] text-center rounded-2xl px-4 py-3.5 outline-none transition-colors disabled:opacity-50"
            />
            <p id="otp-helper-text" className="text-[11px] text-sv-text-subtle text-center">
              Paste or type the 6 digits from your inbox
            </p>
          </div>

          <label className="flex items-start gap-2.5 p-3 rounded-2xl bg-sv-surface-secondary/70 border border-sv-border/60 cursor-pointer select-none group">
            <input
              type="checkbox"
              checked={trustDevice}
              onChange={(e) => setTrustDevice(e.target.checked)}
              disabled={isVerifying || isChallengeBlocked}
              className="mt-0.5 w-4 h-4 rounded bg-sv-input border-sv-border text-[#FF3038] accent-[#FF3038] cursor-pointer"
            />
            <span className="text-xs text-sv-text-secondary leading-snug">
              <strong className="font-semibold text-sv-text block">Trust this browser on this device</strong>
              Skip email codes on future sign-ins from this browser & location.
            </span>
          </label>

          <Button
            type="submit"
            variant="primary"
            size="lg"
            isLoading={isVerifying}
            disabled={isVerifying || isChallengeBlocked || otp.length !== 6}
            className="w-full justify-center shadow-lg shadow-[#FF3038]/25"
          >
            {isChallengeBlocked ? 'Start New Login' : 'Verify & Sign In'}
          </Button>
        </form>

        {/* Secondary Actions */}
        <div className="mt-5 pt-4 border-t border-sv-border/60 flex flex-col sm:flex-row items-center justify-between gap-3">
          <button
            type="button"
            onClick={handleResend}
            disabled={isResending || isVerifying || cooldownSeconds > 0 || maxResendsReached || isExpired}
            className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#FF3038] hover:text-[#ff4f56] disabled:text-sv-text-subtle disabled:cursor-not-allowed transition-colors"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isResending ? 'animate-spin' : ''}`} />
            <span>
              {isResending
                ? 'Sending new code...'
                : maxResendsReached
                  ? 'Resend limit reached'
                  : cooldownSeconds > 0
                    ? `Resend code in ${cooldownSeconds}s`
                    : 'Resend OTP code'}
            </span>
          </button>

          <button
            type="button"
            onClick={() => onCancel?.()}
            disabled={isVerifying || isResending}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-sv-text-muted hover:text-sv-text transition-colors"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>Back to Sign In</span>
          </button>
        </div>
      </div>
    </div>
  );
}
