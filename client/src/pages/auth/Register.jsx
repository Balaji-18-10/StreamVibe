import React, { useState, useEffect, useMemo } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
  Play,
  User,
  AtSign,
  Mail,
  Lock,
  Eye,
  EyeOff,
  AlertCircle,
  ArrowRight,
  CheckCircle2,
} from 'lucide-react';
import { useAuthStore } from '../../store/authStore.js';
import Button from '../../components/ui/Button.jsx';
import GoogleLoginButton from '../../components/auth/GoogleLoginButton.jsx';
import OtpVerificationModal from '../../components/auth/OtpVerificationModal.jsx';
import { validateUsernameInput } from '../../utils/formatters.js';
import toast from 'react-hot-toast';

export default function Register() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const redirectPath = searchParams.get('redirect') || '/';

  const {
    register,
    googleLogin,
    verifyOtpChallenge,
    resendOtpChallenge,
    clearPendingOtpChallenge,
    pendingOtpChallenge,
    otpVerifying,
    otpResending,
    otpError,
    isLoading,
    error,
    clearError,
    isAuthenticated,
  } = useAuthStore();

  const [displayName, setDisplayName] = useState('');
  const [username, setUsername] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [agreeTerms, setAgreeTerms] = useState(false);
  const [validationError, setValidationError] = useState('');

  // Clear errors on mount and stale challenges on unmount
  useEffect(() => {
    clearError();
    return () => clearPendingOtpChallenge();
  }, [clearError, clearPendingOtpChallenge]);

  // If already logged in, redirect
  useEffect(() => {
    if (isAuthenticated) {
      navigate(redirectPath, { replace: true });
    }
  }, [isAuthenticated, navigate, redirectPath]);

  // Password strength calculation
  const passwordStrength = useMemo(() => {
    if (!password) return { score: 0, label: '', color: 'bg-zinc-700' };
    let score = 0;
    if (password.length >= 8) score += 1;
    if (/[A-Z]/.test(password)) score += 1;
    if (/[0-9]/.test(password)) score += 1;
    if (/[^A-Za-z0-9]/.test(password)) score += 1;

    switch (score) {
      case 1:
        return { score: 1, label: 'Weak', color: 'bg-red-500' };
      case 2:
        return { score: 2, label: 'Fair', color: 'bg-amber-500' };
      case 3:
        return { score: 3, label: 'Good', color: 'bg-blue-500' };
      case 4:
        return { score: 4, label: 'Strong', color: 'bg-emerald-500' };
      default:
        return { score: 0, label: 'Too short', color: 'bg-red-500' };
    }
  }, [password]);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setValidationError('');
    clearError();

    const cleanDisplayName = displayName.trim();
    const usernameCheck = validateUsernameInput(username);
    const cleanUsername = usernameCheck.normalized;
    const cleanEmail = email.trim().toLowerCase();

    if (!cleanDisplayName) {
      setValidationError('Please enter your display name.');
      return;
    }
    if (!usernameCheck.valid) {
      setValidationError(usernameCheck.error);
      return;
    }
    if (!cleanEmail) {
      setValidationError('Please enter your email address.');
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      setValidationError('Please enter a valid email address.');
      return;
    }
    if (password.length < 8) {
      setValidationError('Password must be at least 8 characters long.');
      return;
    }
    if (password !== confirmPassword) {
      setValidationError('Passwords do not match.');
      return;
    }
    if (!agreeTerms) {
      setValidationError('Please accept the Terms of Service and Privacy Policy to continue.');
      return;
    }

    const res = await register({
      displayName: cleanDisplayName,
      username: cleanUsername,
      email: cleanEmail,
      password,
    });

    if (res.success) {
      navigate(redirectPath, { replace: true });
    }
  };

  const displayError = validationError || error;

  return (
    <div className="min-h-screen bg-sv-bg flex flex-col justify-center items-center px-4 py-12 relative overflow-hidden">
      {/* Background radial gradient glow */}
      <div className="absolute top-1/4 left-1/2 -translate-x-1/2 -translate-y-1/2 w-96 h-96 bg-[#FF3038]/10 rounded-full blur-3xl pointer-events-none" />

      <div className="w-full max-w-md relative z-10">
        {/* Brand Header */}
        <div className="text-center mb-6">
          <Link
            to="/"
            className="inline-flex items-center gap-2.5 group transition-transform duration-200 hover:scale-105 mb-4"
          >
            <div className="w-11 h-11 rounded-2xl bg-gradient-to-tr from-[#FF3038] to-[#FF6B6B] flex items-center justify-center shadow-lg shadow-[#FF3038]/30">
              <Play className="w-5 h-5 text-white fill-white ml-0.5" />
            </div>
            <span className="text-2xl font-black tracking-tight text-sv-text">
              Stream<span className="text-[#FF3038]">Vibe</span>
            </span>
          </Link>
          <h1 className="text-2xl font-bold text-sv-text tracking-tight">Create your account</h1>
          <p className="text-sm text-sv-text-muted mt-1.5">
            Join thousands of creators and viewers sharing unique video stories
          </p>
        </div>

        {/* Card */}
        <div className="bg-sv-card border border-sv-border rounded-3xl p-6 sm:p-8 shadow-2xl shadow-black/10 dark:shadow-black/80 backdrop-blur-sm">
          {/* Error Banner */}
          {displayError && (
            <div className="mb-6 p-3.5 rounded-2xl bg-red-500/10 border border-red-500/20 flex items-start gap-3 animate-fade-in">
              <AlertCircle className="w-5 h-5 text-red-500 dark:text-red-400 shrink-0 mt-0.5" />
              <p className="text-xs text-red-700 dark:text-red-300 leading-relaxed font-medium">{displayError}</p>
            </div>
          )}

          {/* Continue with Google */}
          <GoogleLoginButton
            isLoading={isLoading}
            onSuccess={async (credential) => {
              setValidationError('');
              clearError();
              const res = await googleLogin(credential);
              if (res.success) {
                navigate(redirectPath, { replace: true });
              } else if (res.otpRequired) {
                toast.success(res.message || 'Verification code sent to your email.');
              }
            }}
            onError={(err) => {
              setValidationError(err.message || 'Google sign-in was canceled or failed.');
            }}
          />

          {/* Divider */}
          <div className="relative my-6">
            <div className="absolute inset-0 flex items-center">
              <div className="w-full border-t border-sv-border" />
            </div>
            <div className="relative flex justify-center text-xs uppercase">
              <span className="bg-sv-card px-3 text-sv-text-subtle font-semibold tracking-wider">
                Or register with email
              </span>
            </div>
          </div>

          <form onSubmit={handleSubmit} className="space-y-4">
            {/* Display Name */}
            <div className="space-y-1.5">
              <label
                htmlFor="displayName"
                className="block text-xs font-semibold text-sv-text-secondary uppercase tracking-wider"
              >
                Channel / Display Name
              </label>
              <div className="relative flex items-center">
                <div className="absolute left-3.5 text-sv-text-muted pointer-events-none">
                  <User className="w-4 h-4" />
                </div>
                <input
                  id="displayName"
                  type="text"
                  placeholder="e.g. Alex Morgan"
                  value={displayName}
                  onChange={(e) => {
                    setDisplayName(e.target.value);
                    if (validationError) setValidationError('');
                  }}
                  className="w-full bg-sv-input border border-sv-border focus:border-[#FF3038] focus:ring-1 focus:ring-[#FF3038] text-sv-text placeholder-sv-text-subtle text-sm rounded-xl pl-10 pr-4 py-3 transition-colors outline-none"
                  disabled={isLoading}
                />
              </div>
            </div>

            {/* Username */}
            <div className="space-y-1.5">
              <label
                htmlFor="username"
                className="block text-xs font-semibold text-sv-text-secondary uppercase tracking-wider"
              >
                Username handle
              </label>
              <div className="relative flex items-center">
                <div className="absolute left-3.5 text-sv-text-muted pointer-events-none">
                  <AtSign className="w-4 h-4" />
                </div>
                <input
                  id="username"
                  type="text"
                  placeholder="e.g. alexmorgan"
                  value={username}
                  onChange={(e) => {
                    setUsername(e.target.value.toLowerCase().replace(/\s+/g, ''));
                    if (validationError) setValidationError('');
                  }}
                  className="w-full bg-sv-input border border-sv-border focus:border-[#FF3038] focus:ring-1 focus:ring-[#FF3038] text-sv-text placeholder-sv-text-subtle rounded-xl pl-10 pr-4 py-3 transition-colors outline-none font-mono text-xs"
                  disabled={isLoading}
                />
              </div>
              <p className="text-[11px] text-sv-text-subtle pl-1">
                Your unique URL will be: streamvibe.io/@{username || 'username'}
              </p>
            </div>

            {/* Email */}
            <div className="space-y-1.5">
              <label
                htmlFor="email"
                className="block text-xs font-semibold text-sv-text-secondary uppercase tracking-wider"
              >
                Email Address
              </label>
              <div className="relative flex items-center">
                <div className="absolute left-3.5 text-sv-text-muted pointer-events-none">
                  <Mail className="w-4 h-4" />
                </div>
                <input
                  id="email"
                  type="email"
                  placeholder="alex@example.com"
                  value={email}
                  onChange={(e) => {
                    setEmail(e.target.value);
                    if (validationError) setValidationError('');
                  }}
                  className="w-full bg-sv-input border border-sv-border focus:border-[#FF3038] focus:ring-1 focus:ring-[#FF3038] text-sv-text placeholder-sv-text-subtle text-sm rounded-xl pl-10 pr-4 py-3 transition-colors outline-none"
                  disabled={isLoading}
                />
              </div>
            </div>

            {/* Password */}
            <div className="space-y-1.5">
              <label
                htmlFor="password"
                className="block text-xs font-semibold text-sv-text-secondary uppercase tracking-wider"
              >
                Password
              </label>
              <div className="relative flex items-center">
                <div className="absolute left-3.5 text-sv-text-muted pointer-events-none">
                  <Lock className="w-4 h-4" />
                </div>
                <input
                  id="password"
                  type={showPassword ? 'text' : 'password'}
                  placeholder="At least 8 characters"
                  value={password}
                  onChange={(e) => {
                    setPassword(e.target.value);
                    if (validationError) setValidationError('');
                  }}
                  className="w-full bg-sv-input border border-sv-border focus:border-[#FF3038] focus:ring-1 focus:ring-[#FF3038] text-sv-text placeholder-sv-text-subtle text-sm rounded-xl pl-10 pr-11 py-3 transition-colors outline-none"
                  disabled={isLoading}
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((prev) => !prev)}
                  tabIndex={-1}
                  className="absolute right-3 p-1 rounded-lg text-sv-text-muted hover:text-sv-text hover:bg-sv-subtle transition-colors"
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                >
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>

              {/* Password strength bar */}
              {password && (
                <div className="pt-1.5 space-y-1">
                  <div className="flex items-center gap-1.5 h-1.5 w-full">
                    {[1, 2, 3, 4].map((step) => (
                      <div
                        key={step}
                        className={`h-full flex-1 rounded-full transition-colors duration-300 ${
                          step <= passwordStrength.score ? passwordStrength.color : 'bg-sv-skeleton'
                        }`}
                      />
                    ))}
                  </div>
                  <div className="flex justify-between items-center text-[10px] text-sv-text-muted">
                    <span>Strength: {passwordStrength.label}</span>
                    <span>Use 8+ chars with uppercase, numbers & symbols</span>
                  </div>
                </div>
              )}
            </div>

            {/* Confirm Password */}
            <div className="space-y-1.5">
              <label
                htmlFor="confirmPassword"
                className="block text-xs font-semibold text-sv-text-secondary uppercase tracking-wider"
              >
                Confirm Password
              </label>
              <div className="relative flex items-center">
                <div className="absolute left-3.5 text-sv-text-muted pointer-events-none">
                  <Lock className="w-4 h-4" />
                </div>
                <input
                  id="confirmPassword"
                  type={showConfirmPassword ? 'text' : 'password'}
                  placeholder="Re-enter your password"
                  value={confirmPassword}
                  onChange={(e) => {
                    setConfirmPassword(e.target.value);
                    if (validationError) setValidationError('');
                  }}
                  className="w-full bg-sv-input border border-sv-border focus:border-[#FF3038] focus:ring-1 focus:ring-[#FF3038] text-sv-text placeholder-sv-text-subtle text-sm rounded-xl pl-10 pr-11 py-3 transition-colors outline-none"
                  disabled={isLoading}
                />
                <button
                  type="button"
                  onClick={() => setShowConfirmPassword((prev) => !prev)}
                  tabIndex={-1}
                  className="absolute right-3 p-1 rounded-lg text-sv-text-muted hover:text-sv-text hover:bg-sv-subtle transition-colors"
                  aria-label={showConfirmPassword ? 'Hide password' : 'Show password'}
                >
                  {showConfirmPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
              {confirmPassword && password === confirmPassword && (
                <p className="text-[11px] text-emerald-600 dark:text-emerald-400 flex items-center gap-1 pl-1">
                  <CheckCircle2 className="w-3.5 h-3.5" /> Passwords match
                </p>
              )}
            </div>

            {/* Terms and conditions */}
            <div className="pt-2">
              <label className="flex items-start gap-3 cursor-pointer select-none group">
                <input
                  type="checkbox"
                  checked={agreeTerms}
                  onChange={(e) => setAgreeTerms(e.target.checked)}
                  className="mt-0.5 w-4 h-4 rounded bg-sv-input border-sv-border text-[#FF3038] focus:ring-0 focus:ring-offset-0 focus:outline-none accent-[#FF3038] cursor-pointer"
                />
                <span className="text-xs text-sv-text-muted leading-normal">
                  I agree to the{' '}
                  <span className="text-sv-text underline">Terms of Service</span> and{' '}
                  <span className="text-sv-text underline">Privacy Policy</span>.
                </span>
              </label>
            </div>

            {/* Submit Button */}
            <div className="pt-3">
              <Button
                type="submit"
                variant="primary"
                size="lg"
                isLoading={isLoading}
                disabled={isLoading}
                className="w-full justify-center shadow-lg shadow-[#FF3038]/25"
                rightIcon={ArrowRight}
              >
                Create Account
              </Button>
            </div>
          </form>

          {/* Footer link to Login */}
          <div className="mt-6 pt-5 border-t border-sv-border/60 text-center">
            <p className="text-xs text-sv-text-muted">
              Already have an account?{' '}
              <Link
                to={redirectPath !== '/' ? `/login?redirect=${encodeURIComponent(redirectPath)}` : '/login'}
                className="text-sv-text hover:text-[#FF3038] font-semibold transition-colors underline-offset-4 hover:underline"
              >
                Sign in
              </Link>
            </p>
          </div>
        </div>

        {/* Back to Home link */}
        <div className="text-center mt-6">
          <Link
            to="/"
            className="text-xs text-sv-text-subtle hover:text-sv-text transition-colors font-medium"
          >
            ← Return to StreamVibe Home
          </Link>
        </div>
      </div>

      <OtpVerificationModal
        challenge={pendingOtpChallenge}
        isVerifying={otpVerifying}
        isResending={otpResending}
        errorMessage={otpError}
        onVerify={async ({ otp, trustDevice }) => {
          const res = await verifyOtpChallenge({ otp, trustDevice });
          if (res.success) {
            toast.success(res.message || 'Verified and signed in securely.');
            navigate(redirectPath, { replace: true });
          }
        }}
        onResend={resendOtpChallenge}
        onCancel={clearPendingOtpChallenge}
      />
    </div>
  );
}
