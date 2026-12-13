/**
 * STREAMVIBE TASK 4: PRODUCTION READINESS & SECURITY HARDENING TEST SUITE
 *
 * Covers:
 * 1. Production Email OTP config validation (missing/placeholder RESEND_API_KEY, EMAIL_FROM, OTP_HMAC_SECRET, mock forbidden)
 * 2. Resend HTTP API success & failure / network-error handling without leaking API keys or OTPs
 * 3. CORS & Socket.IO origin validation (no wildcard * or blind *.vercel.app in production; comma-separated allowlist)
 * 4. Account deletion + clean local session/socket teardown without /auth/logout 401 storms
 * 5. Media URL resolution & optimizeCloudinaryUrl protection against [object Object] / unsafe URLs
 * 6. Trusted-device duration validation (1-90 int), per-user isolation, non-extension of existing devices, & new device application
 */

import http from 'http';
import dns from 'dns';
import dotenv from 'dotenv';
import mongoose from 'mongoose';

dotenv.config();
dns.setServers(['8.8.8.8', '1.1.1.1']);

function createMemoryStorage() {
  const store = new Map();
  return {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
    clear: () => store.clear(),
  };
}

const mockLocalStorage = createMemoryStorage();
const mockSessionStorage = createMemoryStorage();
globalThis.localStorage = mockLocalStorage;
globalThis.sessionStorage = mockSessionStorage;
globalThis.window = {
  localStorage: mockLocalStorage,
  sessionStorage: mockSessionStorage,
  innerWidth: 1280,
  addEventListener: () => {},
  removeEventListener: () => {},
  dispatchEvent: () => {},
};

const { default: app } = await import('./src/app.js');
const { connectDB } = await import('./src/config/db.js');
const { isOriginAllowed, parseAllowedOrigins, getPrimaryClientUrl } = await import('./src/config/env.js');
const {
  validateEmailOtpConfig,
  deliverEmailOtp,
  hashOtpCode,
  registerDevTestOtpSink,
} = await import('./src/services/otpDelivery.service.js');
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
const { useSocketStore } = await import('../client/src/store/socketStore.js');
const {
  resolveMediaUrl,
  optimizeCloudinaryUrl,
  validateUsernameInput,
} = await import('../client/src/utils/formatters.js');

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

async function runProductionReadinessSuite() {
  console.log('\n================================================================================');
  console.log('🛡️  STREAMVIBE TASK 4: PRODUCTION READINESS & SECURITY HARDENING SUITE');
  console.log('================================================================================\n');

  let httpServer = null;
  const createdUserIds = [];

  try {
    // -------------------------------------------------------------------------
    // SECTION 1: Production Email OTP Configuration & Resend Failure Handling
    // -------------------------------------------------------------------------
    console.log('📌 Section 1: Production OTP Validation & Resend API Resilience');

    const missingProdStatus = validateEmailOtpConfig({
      NODE_ENV: 'production',
      EMAIL_OTP_PROVIDER: 'resend',
      RESEND_API_KEY: 're_your_resend_api_key_here',
      EMAIL_FROM: 'StreamVibe Security <no-reply@example.com>',
      OTP_HMAC_SECRET: 'replace_with_high_entropy_random_hex_secret',
    });
    assert(
      missingProdStatus.ready === false &&
        missingProdStatus.missingVars.includes('RESEND_API_KEY') &&
        missingProdStatus.missingVars.includes('EMAIL_FROM') &&
        missingProdStatus.missingVars.includes('OTP_HMAC_SECRET'),
      'Test 1: Production config validator rejects placeholders and flags missing RESEND_API_KEY, EMAIL_FROM, OTP_HMAC_SECRET'
    );

    const mockBlockedStatus = validateEmailOtpConfig({
      NODE_ENV: 'production',
      EMAIL_OTP_PROVIDER: 'mock',
      RESEND_API_KEY: 're_live_example_key_999',
      EMAIL_FROM: 'StreamVibe Security <security@streamvibe.app>',
      OTP_HMAC_SECRET: 'a'.repeat(64),
    });
    assert(
      mockBlockedStatus.ready === false && mockBlockedStatus.issues.some((i) => i.includes('mock')),
      'Test 2: Mock OTP provider is strictly disallowed in production readiness validation'
    );

    const validProdStatus = validateEmailOtpConfig({
      NODE_ENV: 'production',
      EMAIL_OTP_PROVIDER: 'resend',
      RESEND_API_KEY: 're_test_valid_format_key_12345',
      EMAIL_FROM: 'StreamVibe Security <security@streamvibe.app>',
      OTP_HMAC_SECRET: 'b'.repeat(64),
    });
    assert(
      validProdStatus.ready === true && validProdStatus.missingVars.length === 0,
      'Test 3: Valid production Resend, EMAIL_FROM, and OTP_HMAC_SECRET configuration passes cleanly'
    );

    // Runtime production enforcement checks without mutating .env permanently
    const savedEnv = {
      NODE_ENV: process.env.NODE_ENV,
      EMAIL_OTP_PROVIDER: process.env.EMAIL_OTP_PROVIDER,
      RESEND_API_KEY: process.env.RESEND_API_KEY,
      EMAIL_FROM: process.env.EMAIL_FROM,
      OTP_HMAC_SECRET: process.env.OTP_HMAC_SECRET,
    };
    const originalFetch = globalThis.fetch;

    try {
      process.env.NODE_ENV = 'production';
      delete process.env.OTP_HMAC_SECRET;
      let secretErr = null;
      try {
        hashOtpCode('123456', 'salt');
      } catch (err) {
        secretErr = err;
      }
      assert(
        secretErr?.code === 'OTP_SECRET_NOT_CONFIGURED',
        'Test 4: Runtime OTP HMAC refuses JWT fallback and throws explicit error when OTP_HMAC_SECRET is missing in production'
      );

      // Missing live provider / mock fallback forbidden in production
      process.env.OTP_HMAC_SECRET = 'c'.repeat(64);
      process.env.EMAIL_OTP_PROVIDER = 'mock';
      process.env.RESEND_API_KEY = '';
      process.env.EMAIL_FROM = 'StreamVibe <security@streamvibe.app>';
      let mockErr = null;
      try {
        await deliverEmailOtp({ toEmail: 'user@example.invalid', otp: '123456' });
      } catch (err) {
        mockErr = err;
      }
      assert(
        mockErr?.statusCode === 503 && mockErr?.code === 'EMAIL_OTP_UNAVAILABLE',
        'Test 5: deliverEmailOtp refuses silent mock fallback in production (503 EMAIL_OTP_UNAVAILABLE)'
      );

      // Resend API HTTP 500 failure handling + secret non-leakage
      process.env.EMAIL_OTP_PROVIDER = 'resend';
      process.env.RESEND_API_KEY = 're_super_secret_key_never_leak';
      process.env.EMAIL_FROM = 'StreamVibe <security@streamvibe.app>';
      globalThis.fetch = async () => ({
        ok: false,
        status: 500,
        text: async () => 'upstream error',
      });
      let resendHttpErr = null;
      try {
        await deliverEmailOtp({ toEmail: 'user@example.invalid', otp: '654321' });
      } catch (err) {
        resendHttpErr = err;
      }
      assert(
        resendHttpErr?.statusCode === 502 &&
          resendHttpErr?.code === 'EMAIL_OTP_DELIVERY_FAILED' &&
          !resendHttpErr.message.includes('re_super_secret_key_never_leak') &&
          !resendHttpErr.message.includes('654321'),
        'Test 6: Resend HTTP 500 throws safe 502 EMAIL_OTP_DELIVERY_FAILED without exposing API key or OTP'
      );

      // Resend network timeout/throw handling
      globalThis.fetch = async () => {
        throw new Error('ECONNRESET');
      };
      let resendNetErr = null;
      try {
        await deliverEmailOtp({ toEmail: 'user@example.invalid', otp: '654321' });
      } catch (err) {
        resendNetErr = err;
      }
      assert(
        resendNetErr?.statusCode === 502 && resendNetErr?.code === 'EMAIL_OTP_DELIVERY_FAILED',
        'Test 7: Resend network error throws clean 502 EMAIL_OTP_DELIVERY_FAILED'
      );
    } finally {
      globalThis.fetch = originalFetch;
      for (const [k, v] of Object.entries(savedEnv)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }

    // -------------------------------------------------------------------------
    // SECTION 2: CORS Production Strictness
    // -------------------------------------------------------------------------
    console.log('\n📌 Section 2: CORS & Socket.IO Origin Allowlist Hardening');

    const prodCorsEnv = {
      NODE_ENV: 'production',
      CLIENT_URL: 'https://stream-vibe-pearl-beta.vercel.app/, https://custom.streamvibe.app',
    };
    const parsedOrigins = parseAllowedOrigins(prodCorsEnv);
    assert(
      parsedOrigins.length === 2 &&
        isOriginAllowed('https://stream-vibe-pearl-beta.vercel.app', prodCorsEnv) &&
        isOriginAllowed('https://custom.streamvibe.app', prodCorsEnv) &&
        !isOriginAllowed('https://evil-phish.vercel.app', prodCorsEnv) &&
        !isOriginAllowed('http://localhost:5173', prodCorsEnv) &&
        !isOriginAllowed('https://random.example.com', { NODE_ENV: 'production', CLIENT_URL: '*' }),
      'Test 8: Production CORS permits configured CLIENT_URL origins only and rejects wildcards / arbitrary *.vercel.app / localhost'
    );

    // -------------------------------------------------------------------------
    // SECTION 3: Media URL Sanitization ([object Object] Fix)
    // -------------------------------------------------------------------------
    console.log('\n📌 Section 3: Media URL Resolution & Cloudinary Optimization Safety');

    assert(
      resolveMediaUrl({ url: '', publicId: '' }) === '' &&
        resolveMediaUrl({ publicId: 'abc' }) === '' &&
        resolveMediaUrl('[object Object]') === '' &&
        resolveMediaUrl('null') === '' &&
        resolveMediaUrl('javascript:alert(1)') === '' &&
        resolveMediaUrl({ url: 'https://res.cloudinary.com/demo/image/upload/v1/avatar.jpg' }) ===
          'https://res.cloudinary.com/demo/image/upload/v1/avatar.jpg' &&
        optimizeCloudinaryUrl({ url: '', publicId: '' }, { width: 320 }) === '' &&
        optimizeCloudinaryUrl('https://res.cloudinary.com/demo/image/upload/v1/thumb.jpg', { width: 320 }).includes(
          '/upload/f_auto,q_auto,w_320,c_limit/'
        ),
      'Test 9: resolveMediaUrl & optimizeCloudinaryUrl block { url: "" } / [object Object] / unsafe URLs while preserving valid Cloudinary transforms'
    );

    // -------------------------------------------------------------------------
    // SECTION 4: Trusted-Device Duration Preferences & Account Deletion Flow
    // -------------------------------------------------------------------------
    console.log('\n📌 Section 4: Trusted Device Preferences, Isolation & Account Deletion');

    await connectDB();
    httpServer = http.createServer(app);
    await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
    const { port } = httpServer.address();
    api.defaults.baseURL = `http://127.0.0.1:${port}/api/v1`;

    const capturedOtps = [];
    registerDevTestOtpSink((payload) => capturedOtps.push(payload));

    const runId = Date.now().toString(36);
    const emailA = `prod_a_${runId}@example.invalid`;
    const passwordA = 'ProdHardening!99';

    const regRes = await api.post('/auth/register', {
      displayName: 'Prod Hardening User',
      username: `proda_${runId}`,
      email: emailA,
      password: passwordA,
    });
    const tokenA = regRes.data?.data?.accessToken;
    const userAId = regRes.data?.data?.user?._id;
    createdUserIds.push(userAId);

    // Public profile endpoint must NOT expose private trustedDeviceDurationDays setting
    const publicProfileRes = await api.get(`/users/proda_${runId}`);
    assert(
      !('trustedDeviceDurationDays' in (publicProfileRes.data?.data?.channel || {})),
      'Test 10: Public channel profile omits private trustedDeviceDurationDays security preference'
    );

    // Authenticated GET /auth/trusted-devices exposes default 30 days
    const initialTrustedRes = await api.get('/auth/trusted-devices', {
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    const initialDevice = initialTrustedRes.data?.data?.devices?.[0];
    const originalTrustedUntilMs = new Date(initialDevice?.trustedUntil).getTime();

    assert(
      initialTrustedRes.data?.data?.trustedDeviceDurationDays === 30 &&
        initialTrustedRes.data?.data?.devices?.length === 1,
      'Test 11: Authenticated GET /auth/trusted-devices returns configured trustedDeviceDurationDays (30)'
    );

    // Reject unauthenticated preference updates
    let unauthPrefStatus = 0;
    try {
      await api.patch('/auth/trusted-devices/preferences', { trustedDeviceDurationDays: 14 });
    } catch (err) {
      unauthPrefStatus = err.response?.status || 0;
    }
    assert(unauthPrefStatus === 401, 'Test 11b: Unauthenticated PATCH /auth/trusted-devices/preferences returns 401');

    // Reject invalid trusted-device durations
    const badInputs = [0, 91, 15.5, 'abc', null, true];
    let allBadRejected = true;
    for (const val of badInputs) {
      try {
        await api.patch(
          '/auth/trusted-devices/preferences',
          { trustedDeviceDurationDays: val },
          { headers: { Authorization: `Bearer ${tokenA}` } }
        );
        allBadRejected = false;
      } catch (err) {
        if (err.response?.status !== 400) allBadRejected = false;
      }
    }
    assert(allBadRejected, 'Test 12: PATCH /auth/trusted-devices/preferences rejects invalid values (<1, >90, float, string, bool) with 400');

    // Valid update to 7 days
    const updatePrefRes = await api.patch(
      '/auth/trusted-devices/preferences',
      { trustedDeviceDurationDays: 7 },
      { headers: { Authorization: `Bearer ${tokenA}` } }
    );
    const unchangedExistingDevice = await TrustedDevice.findById(initialDevice.id).lean();
    assert(
      updatePrefRes.status === 200 &&
        updatePrefRes.data?.data?.trustedDeviceDurationDays === 7 &&
        new Date(unchangedExistingDevice.trustedUntil).getTime() === originalTrustedUntilMs,
      'Test 13: Updating duration to 7 days succeeds without modifying existing trusted device expiration'
    );

    // New trusted device issued via OTP uses the updated 7-day duration
    const otpLoginRes = await api.post(
      '/auth/login',
      { identifier: emailA, password: passwordA },
      { headers: { 'User-Agent': 'Mozilla/5.0 (Macintosh) Gecko/20100101 Firefox/134.0' } }
    );
    const challengeToken = otpLoginRes.data?.data?.challengeToken;
    const liveOtp = capturedOtps[capturedOtps.length - 1]?.otp;
    await api.post(
      '/auth/otp/verify',
      { challengeToken, otp: liveOtp, trustDevice: true },
      { headers: { 'User-Agent': 'Mozilla/5.0 (Macintosh) Gecko/20100101 Firefox/134.0' } }
    );
    const updatedDevices = (
      await api.get('/auth/trusted-devices', { headers: { Authorization: `Bearer ${tokenA}` } })
    ).data?.data?.devices || [];
    const newFirefoxDevice = updatedDevices.find((d) => d.browser?.name === 'Firefox');
    const diffDays = newFirefoxDevice
      ? (new Date(newFirefoxDevice.trustedUntil).getTime() - new Date(newFirefoxDevice.createdAt).getTime()) /
        (24 * 60 * 60 * 1000)
      : 0;
    assert(
      Boolean(newFirefoxDevice) && Math.abs(diffDays - 7) < 0.1,
      `Test 14: Newly registered trusted device honors updated 7-day duration (measured=${diffDays.toFixed(2)}d)`
    );

    // Failed account deletion (wrong password) preserves sessions & user
    let wrongDeleteStatus = 0;
    try {
      await api.delete('/users/me', {
        data: { password: 'WrongPassword!' },
        headers: { Authorization: `Bearer ${tokenA}` },
      });
    } catch (err) {
      wrongDeleteStatus = err.response?.status || 0;
    }
    const stillExists = await User.exists({ _id: userAId });
    assert(
      wrongDeleteStatus === 401 && Boolean(stillExists),
      'Test 15: Wrong password aborts DELETE /users/me with 401 without removing user or session'
    );

    // Successful account deletion + clean frontend local session + socket teardown
    let logoutCalledCount = 0;
    let refreshCalledCount = 0;
    let disconnectCalled = false;
    useSocketStore.setState({
      socket: {
        disconnect: () => {
          disconnectCalled = true;
        },
      },
      isConnected: true,
    });
    mockLocalStorage.setItem('accessToken', tokenA);
    useAuthStore.setState({ user: { _id: userAId }, accessToken: tokenA, isAuthenticated: true });

    const countInterceptor = api.interceptors.request.use((config) => {
      if (config.url?.includes('/auth/logout')) logoutCalledCount++;
      if (config.url?.includes('/auth/refresh')) refreshCalledCount++;
      return config;
    });

    const delRes = await api.delete('/users/me', {
      data: { password: passwordA },
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    api.interceptors.request.eject(countInterceptor);

    // Frontend calls clearLocalSession() upon delete success
    useAuthStore.getState().clearLocalSession();

    const [userAfterDel, sessionsAfterDel, trustedAfterDel, otpsAfterDel] = await Promise.all([
      User.exists({ _id: userAId }),
      UserSession.countDocuments({ userId: userAId }),
      TrustedDevice.countDocuments({ userId: userAId }),
      OtpChallenge.countDocuments({ userId: userAId }),
    ]);

    assert(
      delRes.status === 200 &&
        !userAfterDel &&
        sessionsAfterDel === 0 &&
        trustedAfterDel === 0 &&
        otpsAfterDel === 0 &&
        logoutCalledCount === 0 &&
        refreshCalledCount === 0 &&
        disconnectCalled === true &&
        useAuthStore.getState().isAuthenticated === false &&
        !mockLocalStorage.getItem('accessToken'),
      'Test 16: Account deletion purges user/sessions/devices/OTP records and clearLocalSession resets auth & socket without triggering /auth/logout or /auth/refresh'
    );

    // Prevent double cleanup errors in finally for deleted User A
    createdUserIds.length = 0;

    // -------------------------------------------------------------------------
    // SECTION 5: Post-Audit Security Hardening Verification
    // -------------------------------------------------------------------------
    console.log('\n📌 Section 5: Password Change Revocation, Delete Re-Auth, Reset URL, Username & Logout');

    // 5a. Comma-separated CLIENT_URL resolves canonical single reset origin
    const prevClientUrl = process.env.CLIENT_URL;
    process.env.CLIENT_URL = 'http://localhost:5173,https://stream-vibe-pearl-beta.vercel.app/';
    const resolvedPrimary = getPrimaryClientUrl(process.env);
    const commaUrlOk =
      resolvedPrimary === 'https://stream-vibe-pearl-beta.vercel.app' && !resolvedPrimary.includes(',');
    assert(
      commaUrlOk &&
        getPrimaryClientUrl({ CLIENT_URL: 'https://a.example.com,https://b.example.com' }) === 'https://a.example.com',
      'Test 17: getPrimaryClientUrl extracts single canonical origin from comma-separated CLIENT_URL'
    );

    // 5b. Username consistency across client validator and server schema
    assert(
      validateUsernameInput('alex.morgan-1_dev').valid === true &&
        validateUsernameInput('Alex Morgan').valid === true &&
        validateUsernameInput('bad!name').valid === false &&
        validateUsernameInput('ab').valid === false &&
        validateUsernameInput('a'.repeat(31)).valid === false,
      'Test 18: Client username validation matches server rules (3-30 chars, a-z0-9_.-)'
    );

    // 5c. Empty password on DELETE /users/me is strictly rejected for password accounts
    const runId2 = `${runId}_sec2`;
    const regSecRes = await api.post('/auth/register', {
      displayName: 'Audit Fix Password User',
      username: `auditpw_${runId2}`,
      email: `auditpw_${runId2}@example.invalid`,
      password: 'AuditPassword!1',
    });
    const pwUserId = regSecRes.data?.data?.user?._id;
    const pwToken1 = regSecRes.data?.data?.accessToken;
    const pwCookies = regSecRes.headers['set-cookie'] || [];
    const pwRefreshCookie = pwCookies.map((c) => c.split(';')[0]).find((c) => c.startsWith('refreshToken='));
    createdUserIds.push(pwUserId);

    // Create forgot-password resetUrl with comma-separated CLIENT_URL
    const forgotRes = await api.post('/auth/forgot-password', { email: `auditpw_${runId2}@example.invalid` });
    const resetUrlSample = forgotRes.data?.data?.resetUrl || '';
    if (prevClientUrl !== undefined) {
      process.env.CLIENT_URL = prevClientUrl;
    } else {
      delete process.env.CLIENT_URL;
    }
    assert(
      forgotRes.status === 200 &&
        resetUrlSample.startsWith('https://stream-vibe-pearl-beta.vercel.app/reset-password/') &&
        !resetUrlSample.includes(','),
      'Test 19: forgotPassword generates clean non-comma-separated resetUrl'
    );

    let emptyDeleteStatus = 0;
    try {
      await api.delete('/users/me', {
        data: {},
        headers: { Authorization: `Bearer ${pwToken1}` },
      });
    } catch (err) {
      emptyDeleteStatus = err.response?.status || 0;
    }
    assert(
      emptyDeleteStatus === 400 && Boolean(await User.exists({ _id: pwUserId })),
      'Test 20: Password account cannot bypass DELETE /users/me with empty password body (400)'
    );

    // 5d. PATCH /auth/change-password revokes ALL existing active sessions
    const changePwRes = await api.patch(
      '/auth/change-password',
      { currentPassword: 'AuditPassword!1', newPassword: 'AuditPassword!2' },
      { headers: { Authorization: `Bearer ${pwToken1}` } }
    );
    let oldTokenStatus = 0;
    try {
      await api.get('/auth/me', { headers: { Authorization: `Bearer ${pwToken1}` } });
    } catch (err) {
      oldTokenStatus = err.response?.status || 0;
    }
    let oldRefreshStatus = 0;
    try {
      await api.post('/auth/refresh', {}, { headers: { Cookie: pwRefreshCookie } });
    } catch (err) {
      oldRefreshStatus = err.response?.status || 0;
    }
    assert(
      changePwRes.status === 200 &&
        changePwRes.data?.data?.sessionsRevoked === true &&
        oldTokenStatus === 401 &&
        oldRefreshStatus === 401,
      'Test 21: PATCH /auth/change-password revokes all active access and refresh sessions immediately'
    );

    // 5e. Google-only account deletion enforces Email OTP / Google re-auth & blocks empty bypass
    const googleUser = await User.create({
      displayName: 'Google Only Audit User',
      username: `gonly_${runId2}`,
      email: `gonly_${runId2}@example.invalid`,
      password: 'random_internal_unusable_secret_string_123456',
      googleId: `google_sub_${runId2}`,
      hasLocalPassword: false,
      isVerified: true,
    });
    createdUserIds.push(googleUser._id);
    const { createUserSession } = await import('./src/services/session.service.js');
    const gSession = await createUserSession({ user: googleUser });
    const gToken = gSession.accessToken;

    let gEmptyDelStatus = 0;
    try {
      await api.delete('/users/me', {
        data: {},
        headers: { Authorization: `Bearer ${gToken}` },
      });
    } catch (err) {
      gEmptyDelStatus = err.response?.status || 0;
    }

    const delOtpReqRes = await api.post('/users/me/delete-otp', {}, { headers: { Authorization: `Bearer ${gToken}` } });
    const delChallengeToken = delOtpReqRes.data?.data?.challengeToken;
    const delOtpCode = capturedOtps[capturedOtps.length - 1]?.otp;

    let gWrongOtpStatus = 0;
    try {
      await api.delete('/users/me', {
        data: { challengeToken: delChallengeToken, otp: '000000' },
        headers: { Authorization: `Bearer ${gToken}` },
      });
    } catch (err) {
      gWrongOtpStatus = err.response?.status || 0;
    }

    const gDelSuccessRes = await api.delete('/users/me', {
      data: { challengeToken: delChallengeToken, otp: delOtpCode },
      headers: { Authorization: `Bearer ${gToken}` },
    });
    assert(
      googleUser.toPublicProfile().authMethod === 'google' &&
        googleUser.toPublicProfile().hasPassword === false &&
        gEmptyDelStatus === 400 &&
        gWrongOtpStatus === 401 &&
        gDelSuccessRes.status === 200 &&
        !(await User.exists({ _id: googleUser._id })),
      'Test 22: Google-only account blocks empty delete bypass (400), rejects wrong OTP (401), and deletes cleanly with Email OTP'
    );

    // 5f. Expired-token POST /auth/logout revokes session via cookie without client /auth/refresh trigger
    const regOutRes = await api.post('/auth/register', {
      displayName: 'Expired Logout User',
      username: `explog_${runId2}`,
      email: `explog_${runId2}@example.invalid`,
      password: 'AuditPassword!1',
    });
    const outUserId = regOutRes.data?.data?.user?._id;
    const outSid = regOutRes.data?.data?.sid;
    const outCookie = (regOutRes.headers['set-cookie'] || [])
      .map((c) => c.split(';')[0])
      .find((c) => c.startsWith('refreshToken='));
    createdUserIds.push(outUserId);

    // Call /auth/logout with expired/invalid bearer + valid refresh cookie via api client interceptor
    let logoutRefreshTriggers = 0;
    mockLocalStorage.setItem('accessToken', 'expired.or.invalid.token');
    const outInterceptor = api.interceptors.request.use((config) => {
      if (config.url?.includes('/auth/refresh')) logoutRefreshTriggers++;
      return config;
    });
    const expiredLogoutRes = await api.post(
      '/auth/logout',
      {},
      { headers: { Authorization: 'Bearer expired.or.invalid.token', Cookie: outCookie } }
    );
    api.interceptors.request.eject(outInterceptor);
    const outSessionAfter = await UserSession.findOne({ sid: outSid }).lean();
    assert(
      expiredLogoutRes.status === 200 &&
        logoutRefreshTriggers === 0 &&
        outSessionAfter?.isRevoked === true,
      'Test 23: Logout with expired accessToken revokes session via refresh cookie without triggering /auth/refresh'
    );

    console.log('\n--------------------------------------------------------------------------------');
    console.log(`📊 Production Readiness Summary: ${passed} passed, ${failed} failed (Total: ${passed + failed})`);
    console.log('--------------------------------------------------------------------------------\n');

    if (failed > 0) process.exitCode = 1;
  } finally {
    if (httpServer) {
      await new Promise((resolve) => httpServer.close(resolve));
    }
    for (const uid of createdUserIds) {
      await Promise.all([
        UserSession.deleteMany({ userId: uid }),
        TrustedDevice.deleteMany({ userId: uid }),
        LoginAttempt.deleteMany({ userId: uid }),
        OtpChallenge.deleteMany({ userId: uid }),
        Playlist.deleteMany({ owner: uid }),
        RateLimitRecord.deleteMany({ key: new RegExp(String(uid)) }),
        User.deleteOne({ _id: uid }),
      ]).catch(() => {});
    }
    await mongoose.disconnect().catch(() => {});
  }
}

runProductionReadinessSuite().catch((err) => {
  console.error('❌ Unhandled Production Readiness suite error:', err);
  process.exit(1);
});
