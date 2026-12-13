/**
 * STREAMVIBE TASK 4 (PHASE E): FRONTEND SECURITY EXPERIENCE & INTEGRATION SUITE
 *
 * Tests real frontend services, authStore OTP state machine, axios 401 interceptor isolation,
 * security dashboard endpoints/formatters, and theme/security invariants against an ephemeral
 * in-process Express server + live MongoDB database.
 */

import http from 'http';
import dns from 'dns';
import dotenv from 'dotenv';
import mongoose from 'mongoose';

dotenv.config();
dns.setServers(['8.8.8.8', '1.1.1.1']);

// ── Install browser globals cleanly before importing client store/services ──
function createMemoryStorage() {
  const store = new Map();
  return {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => {
      store.set(k, String(v));
    },
    removeItem: (k) => {
      store.delete(k);
    },
    clear: () => store.clear(),
    _dump: () => Object.fromEntries(store.entries()),
  };
}

const mockLocalStorage = createMemoryStorage();
const mockSessionStorage = createMemoryStorage();
const dispatchedEvents = [];

globalThis.localStorage = mockLocalStorage;
globalThis.sessionStorage = mockSessionStorage;
globalThis.window = {
  localStorage: mockLocalStorage,
  sessionStorage: mockSessionStorage,
  innerWidth: 1280,
  addEventListener: () => {},
  removeEventListener: () => {},
  dispatchEvent: (ev) => {
    dispatchedEvents.push(ev?.type || String(ev));
  },
};

const { default: app } = await import('./src/app.js');
const { connectDB } = await import('./src/config/db.js');
const { registerDevTestOtpSink } = await import('./src/services/otpDelivery.service.js');
const { default: User } = await import('./src/models/User.model.js');
const { default: UserSession } = await import('./src/models/UserSession.model.js');
const { default: TrustedDevice } = await import('./src/models/TrustedDevice.model.js');
const { default: LoginAttempt } = await import('./src/models/LoginAttempt.model.js');
const { default: OtpChallenge } = await import('./src/models/OtpChallenge.model.js');
const { default: Playlist } = await import('./src/models/Playlist.model.js');
const { default: RateLimitRecord } = await import('./src/models/RateLimitRecord.model.js');

const { default: api } = await import('../client/src/services/api.js');
const { authService } = await import('../client/src/services/index.js');
const { useAuthStore } = await import('../client/src/store/authStore.js');
const { useUIStore } = await import('../client/src/store/uiStore.js');
const {
  formatBrowserSummary,
  formatOsSummary,
  formatDeviceSummary,
  formatApproximateLocation,
  getLoginOutcomeMeta,
  formatAuthMethodLabel,
  getAnomalyLabels,
} = await import('../client/src/utils/securityFormatters.js');

let passed = 0;
let failed = 0;

function assert(condition, name, detail = '') {
  if (condition) {
    console.log(`  ✅ [PASS] ${name}${detail ? ` (${detail})` : ''}`);
    passed++;
  } else {
    console.error(`  ❌ [FAIL] ${name}${detail ? ` — ${detail}` : ''}`);
    failed++;
  }
}

// Simulated per-browser cookie jar attached to our Axios client for realistic cookie testing
function createCookieJar() {
  const cookies = new Map();
  return {
    ingest(setCookieHeader) {
      if (!setCookieHeader) return;
      const list = Array.isArray(setCookieHeader) ? setCookieHeader : [setCookieHeader];
      for (const raw of list) {
        const first = String(raw).split(';')[0];
        const eqIdx = first.indexOf('=');
        if (eqIdx <= 0) continue;
        const key = first.slice(0, eqIdx).trim();
        const val = first.slice(eqIdx + 1).trim();
        if (!val || raw.toLowerCase().includes('max-age=0')) {
          cookies.delete(key);
        } else {
          cookies.set(key, val);
        }
      }
    },
    header() {
      if (cookies.size === 0) return '';
      return Array.from(cookies.entries())
        .map(([k, v]) => `${k}=${v}`)
        .join('; ');
    },
    clear() {
      cookies.clear();
    },
    has(name) {
      return cookies.has(name);
    },
  };
}

async function runPhaseETests() {
  console.log('\n================================================================================');
  console.log('🔐  STREAMVIBE TASK 4 (PHASE E): FRONTEND SECURITY EXPERIENCE & INTEGRATION SUITE');
  console.log('================================================================================\n');

  let httpServer = null;
  let testUserId = null;
  const createdEmail = `phase_e_${Date.now().toString(36)}@example.invalid`;
  const createdUsername = `phasee_${Date.now().toString(36)}`;
  const password = 'PhaseESecurePassword!99';

  const capturedOtps = [];
  registerDevTestOtpSink((payload) => {
    capturedOtps.push(payload);
  });

  const activeCookieJar = createCookieJar();
  let activeUserAgent =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36';
  let refreshCallCount = 0;

  const reqInterceptorId = api.interceptors.request.use((config) => {
    config.headers = config.headers || {};
    if (!config.headers['User-Agent']) {
      config.headers['User-Agent'] = activeUserAgent;
    }
    if (!config.headers.Cookie && !config.skipCookieJar) {
      const cookieHeader = activeCookieJar.header();
      if (cookieHeader) {
        config.headers.Cookie = cookieHeader;
      }
    }
    if (config.url?.includes('/auth/refresh')) {
      refreshCallCount++;
    }
    return config;
  });

  const resInterceptorId = api.interceptors.response.use(
    (response) => {
      if (!response.config?.skipCookieJar) {
        activeCookieJar.ingest(response.headers?.['set-cookie']);
      }
      return response;
    },
    (error) => {
      if (!error.config?.skipCookieJar && error.response?.headers?.['set-cookie']) {
        activeCookieJar.ingest(error.response.headers['set-cookie']);
      }
      return Promise.reject(error);
    }
  );

  try {
    await connectDB();
    httpServer = http.createServer(app);
    await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
    const { port } = httpServer.address();
    api.defaults.baseURL = `http://127.0.0.1:${port}/api/v1`;

    // -------------------------------------------------------------------------
    // SECTION 1: Registration Bootstrap & Normal Login Without OTP
    // -------------------------------------------------------------------------
    console.log('📌 Section 1: Normal Login Without OTP (Familiar Trusted Browser)');

    const regRes = await useAuthStore.getState().register({
      displayName: 'Phase E User',
      username: createdUsername,
      email: createdEmail,
      password,
    });
    testUserId = regRes.user?._id;
    assert(regRes.success && Boolean(testUserId), 'Test 1a: Initial account registration succeeds via authStore');

    // Sync user theme preference to light for Theme verification later
    await api.patch('/users/me/profile', { themePreference: 'light' });
    const browser1Cookies = activeCookieJar.header();
    await useAuthStore.getState().logout();

    const familiarLoginRes = await useAuthStore.getState().login({
      identifier: createdEmail,
      password,
      rememberMe: true,
    });
    assert(
      familiarLoginRes.success === true &&
        familiarLoginRes.otpRequired === false &&
        useAuthStore.getState().isAuthenticated === true &&
        useAuthStore.getState().pendingOtpChallenge === null &&
        Boolean(mockLocalStorage.getItem('accessToken')),
      'Test 1b: Familiar trusted browser completes normal login without OTP challenge'
    );
    assert(
      useUIStore.getState().themePreference === 'light' && useUIStore.getState().theme === 'light',
      'Test 1c: Authenticated theme preference ("light") syncs cleanly on login'
    );

    // -------------------------------------------------------------------------
    // SECTION 2: Unfamiliar Browser -> OTP Required, In-Memory Storage Only
    // -------------------------------------------------------------------------
    console.log('\n📌 Section 2: OTP-Required Login, Invalid/Expired OTP & Resend Cooldown');

    // Simulate second browser (no trusted cookie + different browser UA)
    await useAuthStore.getState().logout();
    activeCookieJar.clear();
    dispatchedEvents.length = 0;
    capturedOtps.length = 0;
    activeUserAgent =
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Gecko/20100101 Firefox/133.0';

    // Set guest theme to dark beforehand so we verify guest vs auth theme isolation
    useUIStore.getState().setThemePreference('dark', { isAuthenticated: false });

    const otpRequiredRes = await useAuthStore.getState().login({
      identifier: createdEmail,
      password,
      rememberMe: true,
    });
    const pendingState = useAuthStore.getState().pendingOtpChallenge;
    const dumpedLocal = JSON.stringify(mockLocalStorage._dump());
    const dumpedSession = JSON.stringify(mockSessionStorage._dump());
    const challengeOtp = capturedOtps[capturedOtps.length - 1]?.otp;

    assert(
      otpRequiredRes.success === false &&
        otpRequiredRes.otpRequired === true &&
        useAuthStore.getState().isAuthenticated === false &&
        !mockLocalStorage.getItem('accessToken') &&
        Boolean(pendingState?.challengeToken) &&
        Boolean(pendingState?.maskedDestination?.includes('***')) &&
        Boolean(challengeOtp),
      'Test 2: Unfamiliar browser login returns otpRequired, leaves user unauthenticated with masked email'
    );
    assert(
      !dumpedLocal.includes(challengeOtp) &&
        !dumpedSession.includes(challengeOtp) &&
        !dumpedLocal.includes('pendingOtpChallenge') &&
        !dumpedLocal.includes(pendingState.challengeToken),
      'Test 3: Neither OTP code nor pending challengeToken is stored in localStorage/sessionStorage'
    );

    // Test Invalid OTP (must return 401 without calling /auth/refresh or clearing pending challenge)
    refreshCallCount = 0;
    const invalidOtpRes = await useAuthStore.getState().verifyOtpChallenge({
      otp: '000000',
      trustDevice: false,
    });
    assert(
      invalidOtpRes.success === false &&
        invalidOtpRes.status === 401 &&
        refreshCallCount === 0 &&
        dispatchedEvents.includes('auth:logout') === false &&
        useAuthStore.getState().isAuthenticated === false &&
        Boolean(useAuthStore.getState().pendingOtpChallenge),
      'Test 4: Invalid OTP rejects cleanly without triggering /auth/refresh or wiping pending challenge'
    );

    // Test OTP resend cooldown (within 60s)
    const cooldownRes = await useAuthStore.getState().resendOtpChallenge();
    assert(
      cooldownRes.success === false &&
        cooldownRes.status === 429 &&
        cooldownRes.code === 'OTP_RESEND_COOLDOWN' &&
        cooldownRes.retryAfterSeconds > 0,
      `Test 5: OTP resend within cooldown returns 429 OTP_RESEND_COOLDOWN (${cooldownRes.retryAfterSeconds}s)`
    );

    // Move lastSentAt backwards so resend succeeds and issues fresh OTP
    await OtpChallenge.updateMany(
      { userId: testUserId, consumedAt: null },
      { $set: { lastSentAt: new Date(Date.now() - 65 * 1000) } }
    );
    capturedOtps.length = 0;
    const resendSuccessRes = await useAuthStore.getState().resendOtpChallenge();
    const resentOtp = capturedOtps[capturedOtps.length - 1]?.otp;
    assert(
      resendSuccessRes.success === true && Boolean(resentOtp) && resentOtp.length === 6,
      'Test 6: Resending OTP after cooldown succeeds and dispatches a new 6-digit code'
    );

    // Verify with valid OTP + trustDevice: true
    const verifiedRes = await useAuthStore.getState().verifyOtpChallenge({
      otp: resentOtp,
      trustDevice: true,
    });
    assert(
      verifiedRes.success === true &&
        verifiedRes.trustedDeviceAdded === true &&
        useAuthStore.getState().isAuthenticated === true &&
        useAuthStore.getState().pendingOtpChallenge === null &&
        Boolean(mockLocalStorage.getItem('accessToken')) &&
        activeCookieJar.has('sv_trusted_device'),
      'Test 7: Valid OTP completes login, issues accessToken + trusted device, and clears challenge'
    );
    assert(
      useUIStore.getState().theme === 'light',
      'Test 8: Light theme preference restores immediately after OTP login over guest dark mode'
    );

    // -------------------------------------------------------------------------
    // SECTION 3: Expired OTP & Max-Attempt Lockout Handling
    // -------------------------------------------------------------------------
    console.log('\n📌 Section 3: Expired OTP & Attempt-Limit Handling');

    const secondBrowserToken = mockLocalStorage.getItem('accessToken');
    // Save trusted cookie for Browser 2, then open Browser 3 cleanly
    const browser2Cookies = activeCookieJar.header();
    activeCookieJar.clear();
    activeUserAgent =
      'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/131.0.0.0 Mobile Safari/537.36';
    mockLocalStorage.removeItem('accessToken');
    useAuthStore.setState({ user: null, accessToken: null, isAuthenticated: false, pendingOtpChallenge: null });

    // Expired OTP flow
    await useAuthStore.getState().login({ identifier: createdEmail, password });
    await OtpChallenge.updateMany(
      { userId: testUserId, consumedAt: null },
      { $set: { expiresAt: new Date(Date.now() - 10 * 1000) } }
    );
    const expiredVerifyRes = await useAuthStore.getState().verifyOtpChallenge({ otp: '123456' });
    assert(
      expiredVerifyRes.success === false &&
        expiredVerifyRes.status === 401 &&
        expiredVerifyRes.challengeTerminal === true &&
        useAuthStore.getState().isAuthenticated === false,
      'Test 9: Expired OTP returns 401 and marks challenge terminal so UI requires fresh login'
    );
    useAuthStore.getState().clearPendingOtpChallenge();

    // Attempt-limit (5 wrong guesses -> 429 lockout)
    capturedOtps.length = 0;
    await useAuthStore.getState().login({ identifier: createdEmail, password });
    const latestValidOtp = capturedOtps[capturedOtps.length - 1]?.otp;
    let lockoutRes = null;
    for (let i = 0; i < 5; i++) {
      lockoutRes = await useAuthStore.getState().verifyOtpChallenge({ otp: '999999' });
    }
    const postLockoutValidRes = await useAuthStore.getState().verifyOtpChallenge({ otp: latestValidOtp });
    assert(
      lockoutRes?.status === 429 &&
        lockoutRes?.challengeTerminal === true &&
        postLockoutValidRes.success === false &&
        postLockoutValidRes.status === 429 &&
        useAuthStore.getState().isAuthenticated === false,
      'Test 10: Five failed OTP guesses trigger 429 lockout and reject even the real OTP afterwards'
    );
    useAuthStore.getState().clearPendingOtpChallenge();

    // -------------------------------------------------------------------------
    // SECTION 4: Security Dashboard Endpoints (Sessions, Trusted Devices, History)
    // -------------------------------------------------------------------------
    console.log('\n📌 Section 4: Active Sessions, Trusted Devices & Login History Integration');

    // Restore Browser 2 authenticated session & cookie
    activeUserAgent =
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Gecko/20100101 Firefox/133.0';
    mockLocalStorage.setItem('accessToken', secondBrowserToken);
    activeCookieJar.clear();
    activeCookieJar.ingest(browser2Cookies.split('; '));
    useAuthStore.setState({ accessToken: secondBrowserToken, isAuthenticated: true });
    await useAuthStore.getState().checkAuth();

    // Create 2 extra concurrent sessions using Browser 1's trusted Chrome cookie
    await api.post(
      '/auth/login',
      { identifier: createdEmail, password },
      {
        skipCookieJar: true,
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36',
          Cookie: browser1Cookies,
        },
      }
    );
    await api.post(
      '/auth/login',
      { identifier: createdEmail, password },
      {
        skipCookieJar: true,
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36',
          Cookie: browser1Cookies,
        },
      }
    );

    const meSessionsRes = await authService.getSessions();
    const activeSessions = meSessionsRes.data?.data?.sessions || [];
    const currentSession = activeSessions.find((s) => s.isCurrent);
    const otherSession = activeSessions.find((s) => !s.isCurrent);

    assert(
      activeSessions.length >= 3 &&
        Boolean(currentSession) &&
        Boolean(otherSession) &&
        activeSessions.every((s) => !('refreshTokenHash' in s)),
      `Test 11: Active sessions lists ${activeSessions.length} sessions, marks current sid, and omits token hashes`
    );

    // Individual session revocation
    const revokeRes = otherSession ? await authService.revokeSession(otherSession.sid) : null;
    const afterRevokeSessions = (await authService.getSessions()).data?.data?.sessions || [];
    assert(
      revokeRes?.data?.data?.revoked === true &&
        Boolean(otherSession) &&
        !afterRevokeSessions.some((s) => s.sid === otherSession.sid) &&
        afterRevokeSessions.some((s) => s.sid === currentSession?.sid),
      'Test 12: Individual session revocation removes target session immediately while preserving current session'
    );

    // Logout from all other sessions (except current)
    const logoutOthersRes = await authService.logoutAll({ exceptCurrent: true });
    const afterLogoutOthersSessions = (await authService.getSessions()).data?.data?.sessions || [];
    assert(
      logoutOthersRes.data?.data?.exceptCurrent === true &&
        afterLogoutOthersSessions.length === 1 &&
        afterLogoutOthersSessions[0].sid === currentSession.sid,
      'Test 12b: POST /auth/logout-all (exceptCurrent: true) revokes remaining other sessions cleanly'
    );

    // Trusted device listing & removal
    const trustedRes = await authService.getTrustedDevices();
    const trustedDevices = trustedRes.data?.data?.devices || [];
    const browser2Trusted = trustedDevices.find((d) => d.browser?.name === 'Firefox');
    assert(
      trustedDevices.length >= 1 &&
        Boolean(browser2Trusted) &&
        trustedDevices.every((d) => !('deviceTrustTokenHash' in d)),
      'Test 13: Trusted devices endpoint returns device metadata without trust token hashes'
    );

    const removeTrustedRes = await authService.revokeTrustedDevice(browser2Trusted.id);
    const remainingTrusted = (await authService.getTrustedDevices()).data?.data?.devices || [];
    assert(
      removeTrustedRes.data?.data?.revoked === true &&
        !remainingTrusted.some((d) => d.id === browser2Trusted.id),
      'Test 14: Removing a trusted device removes it from active list immediately'
    );

    // Removing trust forces OTP on next Firefox login without trust
    await useAuthStore.getState().logout();
    const postTrustRemovalLogin = await useAuthStore.getState().login({
      identifier: createdEmail,
      password,
    });
    assert(
      postTrustRemovalLogin.otpRequired === true && useAuthStore.getState().isAuthenticated === false,
      'Test 15: Subsequent login after trusted device removal requires Email OTP verification'
    );
    const otpAfterTrustRemoval = capturedOtps[capturedOtps.length - 1]?.otp;
    await useAuthStore.getState().verifyOtpChallenge({ otp: otpAfterTrustRemoval, trustDevice: false });

    // Login history listing & outcome distinction + graceful missing GeoIP formatting
    const historyRes = await authService.getLoginHistory({ page: 1, limit: 20 });
    const historyItems = historyRes.data?.data?.history || [];
    const outcomes = new Set(historyItems.map((h) => h.outcome));
    assert(
      historyItems.length >= 4 &&
        outcomes.has('success') &&
        outcomes.has('otp_required') &&
        outcomes.has('otp_failed') &&
        outcomes.has('otp_verified') &&
        outcomes.has('blocked'),
      'Test 16: Login history exposes success, otp_required, otp_failed, otp_verified, and blocked entries'
    );

    // Formatters graceful GeoIP/IP fallbacks & metadata display
    const formattedMissingLoc = formatApproximateLocation(
      { city: 'Unknown', state: 'Unknown', country: 'Unknown', approximateLocation: 'Unavailable' },
      ''
    );
    const formattedOutcome = getLoginOutcomeMeta('otp_required');
    const anomalyBadges = getAnomalyLabels({ isNewDevice: true, isNewBrowser: true, isNewLocation: false });
    assert(
      formattedMissingLoc === 'Location & IP unavailable' &&
        formattedOutcome.label === 'OTP Challenged' &&
        formattedOutcome.category === 'challenge' &&
        anomalyBadges.includes('New device') &&
        anomalyBadges.includes('New browser') &&
        formatBrowserSummary({ name: 'Firefox', version: '133.0' }) === 'Firefox 133.0' &&
        formatOsSummary({ name: 'macOS', version: '10.15.7' }) === 'macOS 10.15.7' &&
        formatDeviceSummary({ type: 'mobile', model: 'Pixel 8' }) === 'Pixel 8 (mobile)' &&
        formatAuthMethodLabel('google') === 'Google',
      'Test 17: Security UI formatters distinguish outcomes and handle missing GeoIP/IP gracefully'
    );

    // -------------------------------------------------------------------------
    // SECTION 5: Network/API Error Resilience & Theme Logout Transition
    // -------------------------------------------------------------------------
    console.log('\n📌 Section 5: Network Failure Handling & Logout Cleanup');

    // Simulate invalid credentials / network rejection without leaving half-authenticated state
    await useAuthStore.getState().logout();
    api.defaults.baseURL = 'http://127.0.0.1:1/api/v1'; // Closed port -> immediate network failure
    const networkFailRes = await useAuthStore.getState().login({
      identifier: createdEmail,
      password,
    });
    assert(
      networkFailRes.success === false &&
        networkFailRes.otpRequired === false &&
        Boolean(networkFailRes.message) &&
        useAuthStore.getState().isAuthenticated === false &&
        !mockLocalStorage.getItem('accessToken'),
      'Test 18: Network failure returns clean error message without fabricating session or leaving loading stuck'
    );
    assert(
      useUIStore.getState().theme === 'dark',
      'Test 19: Logout safely falls back to persisted guest theme preference ("dark")'
    );

    // Check API failure handling on security endpoints gracefully (rejects promise cleanly)
    let sessionsErrCaught = false;
    try {
      await authService.getSessions();
    } catch {
      sessionsErrCaught = true;
    }
    assert(sessionsErrCaught, 'Test 20: Security endpoint network errors surface cleanly for retry UI handling');

    console.log('\n--------------------------------------------------------------------------------');
    console.log(`📊 Phase E Summary: ${passed} passed, ${failed} failed (Total: ${passed + failed})`);
    console.log('--------------------------------------------------------------------------------\n');

    if (failed > 0) {
      process.exitCode = 1;
    }
  } finally {
    api.interceptors.request.eject(reqInterceptorId);
    api.interceptors.response.eject(resInterceptorId);

    if (httpServer) {
      await new Promise((resolve) => httpServer.close(resolve));
    }

    if (testUserId) {
      await Promise.all([
        UserSession.deleteMany({ userId: testUserId }),
        TrustedDevice.deleteMany({ userId: testUserId }),
        LoginAttempt.deleteMany({ userId: testUserId }),
        OtpChallenge.deleteMany({ userId: testUserId }),
        Playlist.deleteMany({ owner: testUserId }),
        RateLimitRecord.deleteMany({ key: new RegExp(String(testUserId)) }),
        User.deleteOne({ _id: testUserId }),
      ]).catch(() => {});
    }

    await mongoose.disconnect().catch(() => {});
  }
}

runPhaseETests().catch((err) => {
  console.error('❌ Unhandled Phase E test failure:', err);
  process.exit(1);
});
