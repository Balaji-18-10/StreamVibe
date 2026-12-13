import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { authService } from '../services/index.js';
import { registerAuthThemeHooks, useUIStore } from './uiStore.js';
import { useSocketStore } from './socketStore.js';

function getStoredAccessToken() {
  if (typeof window === 'undefined' || typeof window.localStorage === 'undefined') {
    return null;
  }
  try {
    return window.localStorage.getItem('accessToken');
  } catch {
    return null;
  }
}

function setStoredAccessToken(token) {
  if (typeof window === 'undefined' || typeof window.localStorage === 'undefined') {
    return;
  }
  try {
    if (token) {
      window.localStorage.setItem('accessToken', token);
    } else {
      window.localStorage.removeItem('accessToken');
    }
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}

function buildPendingOtpChallenge(payload = {}) {
  const now = Date.now();
  const expiresInSeconds = Number(payload.expiresInSeconds) || 600;
  const resendCooldownSeconds = Number(payload.resendCooldownSeconds) || 60;
  return {
    challengeToken: payload.challengeToken || '',
    channel: payload.channel || 'email',
    maskedDestination: payload.maskedDestination || '',
    expiresInSeconds,
    resendCooldownSeconds,
    receivedAt: now,
    expiresAtMs: now + expiresInSeconds * 1000,
    challengeTerminal: false,
  };
}

function isTerminalOtpError(status, message = '') {
  const lower = String(message).toLowerCase();
  return (
    status === 429 ||
    lower.includes('expired') ||
    lower.includes('already been used') ||
    lower.includes('no longer valid') ||
    lower.includes('maximum otp') ||
    lower.includes('initiate a new login')
  );
}

/**
 * Auth store — persists authenticated user + token to localStorage.
 * Keeps pending OTP verification challenges strictly in-memory only.
 */
export const useAuthStore = create(
  persist(
    (set, get) => ({
      user: null,
      accessToken: null,
      isAuthenticated: false,
      isLoading: false,
      isCheckingAuth: false,
      error: null,

      // In-memory-only Smart Login OTP challenge state (never persisted to Web Storage)
      pendingOtpChallenge: null,
      otpVerifying: false,
      otpResending: false,
      otpError: null,

      // ── Actions ──────────────────────────────────────────
      login: async (credentials) => {
        set({ isLoading: true, error: null, otpError: null, pendingOtpChallenge: null });
        try {
          const { data } = await authService.login(credentials);
          const payload = data?.data || {};

          if (payload.otpRequired) {
            const challenge = buildPendingOtpChallenge(payload);
            set({
              isLoading: false,
              isAuthenticated: false,
              accessToken: null,
              user: null,
              pendingOtpChallenge: challenge,
              error: null,
              otpError: null,
            });
            return {
              success: false,
              otpRequired: true,
              challenge,
              message: data?.message || 'Verification code sent to your email.',
            };
          }

          const { user, accessToken } = payload;
          if (!accessToken || !user) {
            throw new Error('Authentication response was incomplete.');
          }
          setStoredAccessToken(accessToken);
          set({
            user,
            accessToken,
            isAuthenticated: true,
            isLoading: false,
            error: null,
            otpError: null,
            pendingOtpChallenge: null,
          });
          useUIStore.getState().syncThemeFromAuth(user);
          return { success: true, otpRequired: false, user };
        } catch (err) {
          const message = err.response?.data?.message || err.message || 'Login failed. Please check your credentials.';
          set({ isLoading: false, error: message, pendingOtpChallenge: null });
          return { success: false, otpRequired: false, message };
        }
      },

      googleLogin: async (credential) => {
        set({ isLoading: true, error: null, otpError: null, pendingOtpChallenge: null });
        try {
          const { data } = await authService.googleAuth({ credential });
          const payload = data?.data || {};

          if (payload.otpRequired) {
            const challenge = buildPendingOtpChallenge(payload);
            set({
              isLoading: false,
              isAuthenticated: false,
              accessToken: null,
              user: null,
              pendingOtpChallenge: challenge,
              error: null,
              otpError: null,
            });
            return {
              success: false,
              otpRequired: true,
              challenge,
              message: data?.message || 'Verification code sent to your email.',
            };
          }

          const { user, accessToken } = payload;
          if (!accessToken || !user) {
            throw new Error('Google authentication response was incomplete.');
          }
          setStoredAccessToken(accessToken);
          set({
            user,
            accessToken,
            isAuthenticated: true,
            isLoading: false,
            error: null,
            otpError: null,
            pendingOtpChallenge: null,
          });
          useUIStore.getState().syncThemeFromAuth(user);
          return { success: true, otpRequired: false, user };
        } catch (err) {
          const message = err.response?.data?.message || err.message || 'Google sign-in failed. Please try again.';
          set({ isLoading: false, error: message, pendingOtpChallenge: null });
          return { success: false, otpRequired: false, message };
        }
      },

      verifyOtpChallenge: async ({ otp, trustDevice = false }) => {
        if (get().otpVerifying) {
          return { success: false, duplicate: true };
        }

        const pending = get().pendingOtpChallenge;
        if (!pending?.challengeToken) {
          const message = 'Verification challenge has expired. Please sign in again.';
          set({ otpError: message });
          return { success: false, message, challengeTerminal: true };
        }

        const cleanOtp = String(otp || '').trim();
        set({ otpVerifying: true, otpError: null });
        try {
          const { data } = await authService.verifyOtp({
            challengeToken: pending.challengeToken,
            otp: cleanOtp,
            trustDevice: Boolean(trustDevice),
          });
          const payload = data?.data || {};
          const { user, accessToken, trustedDeviceAdded } = payload;

          if (!accessToken || !user) {
            throw new Error('Verification succeeded but session payload was incomplete.');
          }

          setStoredAccessToken(accessToken);
          set({
            user,
            accessToken,
            isAuthenticated: true,
            otpVerifying: false,
            otpResending: false,
            otpError: null,
            error: null,
            pendingOtpChallenge: null,
          });
          useUIStore.getState().syncThemeFromAuth(user);
          return {
            success: true,
            user,
            trustedDeviceAdded: Boolean(trustedDeviceAdded),
            message: data?.message || 'Verification successful.',
          };
        } catch (err) {
          const status = err.response?.status;
          const code = err.response?.data?.code;
          const message =
            err.response?.data?.message ||
            'Unable to verify code. Please check the digits or try again.';
          const terminal = isTerminalOtpError(status, message);

          set((state) => ({
            otpVerifying: false,
            otpError: message,
            pendingOtpChallenge: state.pendingOtpChallenge
              ? { ...state.pendingOtpChallenge, challengeTerminal: terminal }
              : null,
          }));
          return {
            success: false,
            status,
            code,
            message,
            challengeTerminal: terminal,
          };
        }
      },

      resendOtpChallenge: async () => {
        if (get().otpResending) {
          return { success: false, duplicate: true };
        }

        const pending = get().pendingOtpChallenge;
        if (!pending?.challengeToken) {
          const message = 'Verification session expired. Please sign in again.';
          set({ otpError: message });
          return { success: false, message, challengeTerminal: true };
        }

        set({ otpResending: true, otpError: null });
        try {
          const { data } = await authService.resendOtp({
            challengeToken: pending.challengeToken,
          });
          const payload = data?.data || {};
          const now = Date.now();
          const expiresInSeconds = Number(payload.expiresInSeconds) || pending.expiresInSeconds || 600;
          const resendCooldownSeconds = Number(payload.resendCooldownSeconds) || 60;

          set((state) => ({
            otpResending: false,
            otpError: null,
            pendingOtpChallenge: state.pendingOtpChallenge
              ? {
                  ...state.pendingOtpChallenge,
                  maskedDestination: payload.maskedDestination || state.pendingOtpChallenge.maskedDestination,
                  expiresInSeconds,
                  resendCooldownSeconds,
                  receivedAt: now,
                  expiresAtMs: now + expiresInSeconds * 1000,
                  challengeTerminal: false,
                }
              : null,
          }));

          return {
            success: true,
            resendCooldownSeconds,
            expiresInSeconds,
            message: data?.message || 'A new verification code has been sent to your email.',
          };
        } catch (err) {
          const status = err.response?.status;
          const code = err.response?.data?.code;
          const retryAfterSeconds = Number(err.response?.data?.retryAfterSeconds) || 0;
          const message =
            err.response?.data?.message || 'Failed to resend verification code. Please try again.';
          const terminal =
            code === 'OTP_MAX_RESENDS' ||
            status === 401 ||
            message.toLowerCase().includes('expired');

          set((state) => ({
            otpResending: false,
            otpError: message,
            pendingOtpChallenge: state.pendingOtpChallenge
              ? {
                  ...state.pendingOtpChallenge,
                  challengeTerminal: terminal || state.pendingOtpChallenge.challengeTerminal,
                }
              : null,
          }));
          return {
            success: false,
            status,
            code,
            retryAfterSeconds,
            message,
            challengeTerminal: terminal,
          };
        }
      },

      clearPendingOtpChallenge: () =>
        set({
          pendingOtpChallenge: null,
          otpVerifying: false,
          otpResending: false,
          otpError: null,
        }),

      register: async (userData) => {
        set({ isLoading: true, error: null, otpError: null, pendingOtpChallenge: null });
        try {
          const { data } = await authService.register(userData);
          const { user, accessToken } = data.data;
          setStoredAccessToken(accessToken);
          set({ user, accessToken, isAuthenticated: true, isLoading: false, error: null });
          useUIStore.getState().syncThemeFromAuth(user);
          return { success: true, user };
        } catch (err) {
          const message = err.response?.data?.message || 'Registration failed. Please try again.';
          set({ isLoading: false, error: message });
          return { success: false, message };
        }
      },

      forgotPassword: async (email) => {
        set({ isLoading: true, error: null });
        try {
          const { data } = await authService.forgotPassword({ email });
          set({ isLoading: false });
          return { success: true, data: data.data, message: data.message };
        } catch (err) {
          const message = err.response?.data?.message || 'Failed to request password reset.';
          set({ isLoading: false, error: message });
          return { success: false, message };
        }
      },

      resetPassword: async (token, newPassword) => {
        set({ isLoading: true, error: null });
        try {
          const { data } = await authService.resetPassword(token, { password: newPassword });
          const { user, accessToken } = data.data || {};
          if (accessToken) {
            setStoredAccessToken(accessToken);
            set({ user, accessToken, isAuthenticated: true, isLoading: false, error: null });
            if (user) useUIStore.getState().syncThemeFromAuth(user);
          } else {
            set({ isLoading: false });
          }
          return { success: true, message: data.message };
        } catch (err) {
          const message = err.response?.data?.message || 'Password reset failed or token expired.';
          set({ isLoading: false, error: message });
          return { success: false, message };
        }
      },

      checkAuth: async () => {
        const token = getStoredAccessToken();
        if (!token && !get().isAuthenticated) {
          useUIStore.getState().syncThemeFromAuth(null);
          return null;
        }

        set({ isCheckingAuth: true });
        try {
          const { data } = await authService.getMe();
          const user = data.data?.user || data.data;
          set({ user, isAuthenticated: true, isCheckingAuth: false });
          useUIStore.getState().syncThemeFromAuth(user);
          return user;
        } catch {
          // Token may be expired, attempt refresh
          try {
            const { data } = await authService.refreshToken();
            const { accessToken, user } = data.data;
            setStoredAccessToken(accessToken);
            set({ user, accessToken, isAuthenticated: true, isCheckingAuth: false });
            useUIStore.getState().syncThemeFromAuth(user);
            return user;
          } catch {
            setStoredAccessToken(null);
            set({ user: null, accessToken: null, isAuthenticated: false, isCheckingAuth: false });
            useUIStore.getState().syncThemeFromAuth(null);
            return null;
          }
        }
      },

      clearLocalSession: () => {
        setStoredAccessToken(null);
        useSocketStore.getState().disconnect();
        set({
          user: null,
          accessToken: null,
          isAuthenticated: false,
          error: null,
          otpError: null,
          pendingOtpChallenge: null,
        });
        useUIStore.getState().syncThemeFromAuth(null);
      },

      logout: async () => {
        try {
          await authService.logout();
        } catch {
          // Ignore network errors on logout
        } finally {
          setStoredAccessToken(null);
          useSocketStore.getState().disconnect();
          set({
            user: null,
            accessToken: null,
            isAuthenticated: false,
            error: null,
            otpError: null,
            pendingOtpChallenge: null,
          });
          useUIStore.getState().syncThemeFromAuth(null);
        }
      },

      updateUser: (updatedFields) => {
        set((state) => ({ user: state.user ? { ...state.user, ...updatedFields } : updatedFields }));
        if (updatedFields?.themePreference !== undefined) {
          useUIStore.getState().syncThemeFromAuth(get().user);
        }
      },

      setToken: (token) => {
        setStoredAccessToken(token || null);
        set({ accessToken: token || null });
      },

      clearError: () => set({ error: null, otpError: null }),
    }),
    {
      name: 'streamvibe-auth',
      partialize: (state) => ({
        user: state.user,
        accessToken: state.accessToken,
        isAuthenticated: state.isAuthenticated,
      }),
    }
  )
);

registerAuthThemeHooks({
  updateUser: (updatedFields) => {
    useAuthStore.setState((state) => ({
      user: state.user ? { ...state.user, ...updatedFields } : updatedFields,
    }));
  },
});

// Listen for global auth:logout events from api interceptor
if (typeof window !== 'undefined') {
  window.addEventListener('auth:logout', () => {
    useSocketStore.getState().disconnect();
    useAuthStore.setState({
      user: null,
      accessToken: null,
      isAuthenticated: false,
      error: null,
      otpError: null,
      pendingOtpChallenge: null,
    });
    useUIStore.getState().syncThemeFromAuth(null);
  });
}
