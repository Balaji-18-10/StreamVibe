import { BrowserRouter, Routes, Route } from 'react-router-dom';
import { lazy, Suspense, useEffect } from 'react';
import MainLayout from '@components/layout/MainLayout.jsx';
import PageLoader from '@components/ui/PageLoader.jsx';
import ErrorBoundary from '@components/ui/ErrorBoundary.jsx';
import ProtectedRoute from '@components/auth/ProtectedRoute.jsx';
import PublicOnlyRoute from '@components/auth/PublicOnlyRoute.jsx';
import { useAuthStore } from '@store/authStore.js';
import { useUIStore } from '@store/uiStore.js';
import { applyThemeToDocument, getMsUntilNextKolkataTransition } from './utils/theme.js';

// Pages — lazy loaded
const Home = lazy(() => import('@pages/Home.jsx'));
const Watch = lazy(() => import('@pages/Watch.jsx'));
const Shorts = lazy(() => import('@pages/Shorts.jsx'));
const Search = lazy(() => import('@pages/Search.jsx'));
const Channel = lazy(() => import('@pages/Channel.jsx'));
const Subscriptions = lazy(() => import('@pages/Subscriptions.jsx'));
const Library = lazy(() => import('@pages/Library.jsx'));
const Downloads = lazy(() => import('@pages/Downloads.jsx'));
const History = lazy(() => import('@pages/History.jsx'));
const Playlists = lazy(() => import('@pages/Playlists.jsx'));
const PlaylistDetail = lazy(() => import('@pages/PlaylistDetail.jsx'));
const CreatorStudio = lazy(() => import('@pages/CreatorStudio.jsx'));
const Upload = lazy(() => import('@pages/Upload.jsx'));
const Settings = lazy(() => import('@pages/Settings.jsx'));
const SubscriptionPlans = lazy(() => import('@pages/SubscriptionPlans.jsx'));
const AdminDashboard = lazy(() => import('@pages/AdminDashboard.jsx'));
const Login = lazy(() => import('@pages/auth/Login.jsx'));
const Register = lazy(() => import('@pages/auth/Register.jsx'));
const ForgotPassword = lazy(() => import('@pages/auth/ForgotPassword.jsx'));
const ResetPassword = lazy(() => import('@pages/auth/ResetPassword.jsx'));
const NotFound = lazy(() => import('@pages/NotFound.jsx'));

function App() {
  const checkAuth = useAuthStore((state) => state.checkAuth);
  const user = useAuthStore((state) => state.user);
  const isAuthenticated = useAuthStore((state) => state.isAuthenticated);
  const theme = useUIStore((state) => state.theme);
  const themePreference = useUIStore((state) => state.themePreference);
  const syncThemeFromAuth = useUIStore((state) => state.syncThemeFromAuth);
  const refreshAutoTheme = useUIStore((state) => state.refreshAutoTheme);

  useEffect(() => {
    checkAuth();
  }, [checkAuth]);

  // Keep DOM synchronized whenever active theme or auth identity updates
  useEffect(() => {
    applyThemeToDocument(theme);
  }, [theme]);

  const userId = user?._id;
  const userThemePreference = user?.themePreference;

  useEffect(() => {
    syncThemeFromAuth(isAuthenticated ? { _id: userId, themePreference: userThemePreference } : null);
  }, [isAuthenticated, userId, userThemePreference, syncThemeFromAuth]);

  // Automatic Asia/Kolkata transition scheduling (05:00 IST -> Light, 12:00 IST -> Dark)
  useEffect(() => {
    if (themePreference !== 'auto') return undefined;

    refreshAutoTheme();
    let timerId = null;

    const scheduleNextTransition = () => {
      const delay = getMsUntilNextKolkataTransition();
      timerId = window.setTimeout(() => {
        refreshAutoTheme();
        scheduleNextTransition();
      }, delay);
    };

    scheduleNextTransition();

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        refreshAutoTheme();
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      if (timerId) window.clearTimeout(timerId);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [themePreference, refreshAutoTheme]);

  return (
    <ErrorBoundary>
      <BrowserRouter>
        <Suspense fallback={<PageLoader />}>
          <Routes>
          {/* Public-only Auth pages (redirect to / if already logged in) */}
          <Route element={<PublicOnlyRoute />}>
            <Route path="/login" element={<Login />} />
            <Route path="/register" element={<Register />} />
            <Route path="/forgot-password" element={<ForgotPassword />} />
            <Route path="/reset-password" element={<ResetPassword />} />
            <Route path="/reset-password/:token" element={<ResetPassword />} />
          </Route>

          {/* Main app layout */}
          <Route element={<MainLayout />}>
            {/* Public routes */}
            <Route path="/" element={<Home />} />
            <Route path="/watch/:videoId" element={<Watch />} />
            <Route path="/shorts" element={<Shorts />} />
            <Route path="/shorts/:videoId" element={<Shorts />} />
            <Route path="/search" element={<Search />} />
            <Route path="/playlists/:playlistId" element={<PlaylistDetail />} />
            <Route path="/channel/:username" element={<Channel />} />
            <Route path="/:username" element={<Channel />} />
            <Route path="/plans" element={<SubscriptionPlans />} />
            <Route path="/premium" element={<SubscriptionPlans />} />

            {/* Protected routes (require authenticated session) */}
            <Route element={<ProtectedRoute />}>
              <Route path="/subscriptions" element={<Subscriptions />} />
              <Route path="/library" element={<Library />} />
              <Route path="/downloads" element={<Downloads />} />
              <Route path="/history" element={<History />} />
              <Route path="/playlists" element={<Playlists />} />
              <Route path="/studio" element={<CreatorStudio />} />
              <Route path="/upload" element={<Upload />} />
              <Route path="/settings" element={<Settings />} />
            </Route>

            {/* Admin only route */}
            <Route element={<ProtectedRoute requireAdmin />}>
              <Route path="/admin" element={<AdminDashboard />} />
            </Route>
          </Route>

          <Route path="*" element={<NotFound />} />
        </Routes>
      </Suspense>
    </BrowserRouter>
  </ErrorBoundary>
  );
}

export default App;
