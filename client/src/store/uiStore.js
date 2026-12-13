import { create } from 'zustand';
import { userService } from '../services/index.js';
import {
  AUTH_STORAGE_KEY,
  applyThemeToDocument,
  getStoredGuestThemePreference,
  normalizeThemePreference,
  resolveTheme,
  setStoredGuestThemePreference,
} from '../utils/theme.js';

let authUserUpdater = null;

export function registerAuthThemeHooks({ updateUser } = {}) {
  authUserUpdater = typeof updateUser === 'function' ? updateUser : null;
}

function getInitialPersistedAuthState() {
  if (typeof window === 'undefined') {
    return { isAuthenticated: false, user: null };
  }
  try {
    const raw = window.localStorage.getItem(AUTH_STORAGE_KEY);
    if (!raw) return { isAuthenticated: false, user: null };
    const parsed = JSON.parse(raw);
    const state = parsed?.state;
    if (state?.isAuthenticated && state?.user) {
      return { isAuthenticated: true, user: state.user };
    }
  } catch {
    // Ignore malformed persisted auth payload
  }
  return { isAuthenticated: false, user: null };
}

function computeInitialThemeState() {
  const { isAuthenticated, user } = getInitialPersistedAuthState();
  const initialPreference = isAuthenticated
    ? normalizeThemePreference(user?.themePreference)
    : getStoredGuestThemePreference();
  const resolved = resolveTheme({ themePreference: initialPreference });

  return {
    themePreference: resolved.themePreference,
    theme: resolved.activeTheme,
    themeSource: resolved.source,
    isAuthenticatedThemeMode: isAuthenticated,
    themeOwnerId: user?._id || null,
  };
}

const initialThemeState = computeInitialThemeState();
if (typeof document !== 'undefined') {
  applyThemeToDocument(initialThemeState.theme);
}

/**
 * UI store — sidebar state, centralized Light/Dark theme state, modals.
 */
export const useUIStore = create((set, get) => ({
  sidebarOpen: typeof window !== 'undefined' ? window.innerWidth >= 1024 : false,
  sidebarCollapsed: false,

  // Theme State ('auto' | 'light' | 'dark' preference, 'light' | 'dark' resolved theme)
  themePreference: initialThemeState.themePreference,
  theme: initialThemeState.theme,
  themeSource: initialThemeState.themeSource,
  isAuthenticatedThemeMode: initialThemeState.isAuthenticatedThemeMode,
  themeOwnerId: initialThemeState.themeOwnerId,
  themeSaving: false,
  themeError: null,

  // Modals
  loginModalOpen: false,
  uploadModalOpen: false,

  toggleSidebar: () => set((state) => ({ sidebarOpen: !state.sidebarOpen })),
  collapseSidebar: (val) => set({ sidebarCollapsed: val }),
  setSidebarOpen: (val) => set({ sidebarOpen: val }),

  openLoginModal: () => set({ loginModalOpen: true }),
  closeLoginModal: () => set({ loginModalOpen: false }),
  openUploadModal: () => set({ uploadModalOpen: true }),
  closeUploadModal: () => set({ uploadModalOpen: false }),

  /**
   * Synchronizes active theme from an authenticated user profile (or falls back to guest
   * localStorage when user is null). Ensures stale guest localStorage never overrides a logged-in profile.
   */
  syncThemeFromAuth: (user, options = {}) => {
    const doc = options.doc ?? (typeof document !== 'undefined' ? document : null);
    const isAuth = Boolean(user);
    const preference = isAuth
      ? normalizeThemePreference(user.themePreference)
      : getStoredGuestThemePreference(options.storage);

    const resolved = resolveTheme({
      themePreference: preference,
      date: options.date,
    });

    applyThemeToDocument(resolved.activeTheme, doc);
    set({
      themePreference: resolved.themePreference,
      theme: resolved.activeTheme,
      themeSource: resolved.source,
      isAuthenticatedThemeMode: isAuth,
      themeOwnerId: user?._id || null,
      themeError: null,
    });

    return resolved;
  },

  /**
   * Re-evaluates theme when preference is 'auto' (used on mount, visibility restore, and IST boundary timers).
   */
  refreshAutoTheme: (options = {}) => {
    const { themePreference, theme } = get();
    if (themePreference !== 'auto') {
      return null;
    }
    const resolved = resolveTheme({
      themePreference: 'auto',
      date: options.date,
    });
    const doc = options.doc ?? (typeof document !== 'undefined' ? document : null);
    if (resolved.activeTheme !== theme) {
      applyThemeToDocument(resolved.activeTheme, doc);
      set({
        theme: resolved.activeTheme,
        themeSource: resolved.source,
      });
    } else if (doc) {
      applyThemeToDocument(resolved.activeTheme, doc);
    }
    return resolved;
  },

  /**
   * Updates theme preference ('auto' | 'light' | 'dark').
   * For authenticated users, saves to backend profile API and rolls back cleanly on error.
   * For guests, persists to guest localStorage.
   */
  setThemePreference: async (nextPreference, options = {}) => {
    const cleanPref = normalizeThemePreference(nextPreference);
    const doc = options.doc ?? (typeof document !== 'undefined' ? document : null);
    const state = get();

    const prevPreference = state.themePreference;
    const prevTheme = state.theme;
    const prevSource = state.themeSource;

    const isAuth =
      typeof options.isAuthenticated === 'boolean'
        ? options.isAuthenticated
        : state.isAuthenticatedThemeMode;

    const resolved = resolveTheme({
      themePreference: cleanPref,
      date: options.date,
    });

    // Apply immediately to UI + DOM for responsive feedback
    applyThemeToDocument(resolved.activeTheme, doc);
    set({
      themePreference: resolved.themePreference,
      theme: resolved.activeTheme,
      themeSource: resolved.source,
      themeSaving: isAuth,
      themeError: null,
    });

    if (!isAuth) {
      setStoredGuestThemePreference(resolved.themePreference, options.storage);
      return {
        success: true,
        themePreference: resolved.themePreference,
        activeTheme: resolved.activeTheme,
        source: resolved.source,
      };
    }

    try {
      const saveFn = options.saveProfile || ((payload) => userService.updateProfile(payload));
      const res = await saveFn({ themePreference: resolved.themePreference });
      const updatedUser = res?.data?.data?.user || null;

      if (updatedUser) {
        if (typeof options.onUserSynced === 'function') {
          options.onUserSynced(updatedUser);
        } else if (authUserUpdater) {
          authUserUpdater(updatedUser);
        }
      }

      const finalPref = updatedUser?.themePreference
        ? normalizeThemePreference(updatedUser.themePreference)
        : resolved.themePreference;
      const finalResolved = resolveTheme({
        themePreference: finalPref,
        date: options.date,
      });

      applyThemeToDocument(finalResolved.activeTheme, doc);
      set({
        themePreference: finalResolved.themePreference,
        theme: finalResolved.activeTheme,
        themeSource: finalResolved.source,
        themeSaving: false,
        themeError: null,
      });

      return {
        success: true,
        user: updatedUser,
        themePreference: finalResolved.themePreference,
        activeTheme: finalResolved.activeTheme,
        source: finalResolved.source,
      };
    } catch (err) {
      const message =
        err?.response?.data?.message || err?.message || 'Failed to save theme preference.';

      // Roll back store & DOM so UI never drifts from saved profile state
      applyThemeToDocument(prevTheme, doc);
      set({
        themePreference: prevPreference,
        theme: prevTheme,
        themeSource: prevSource,
        themeSaving: false,
        themeError: message,
      });

      return {
        success: false,
        message,
        rolledBackTo: prevPreference,
      };
    }
  },
}));
