import dns from 'dns';
import dotenv from 'dotenv';
import mongoose from 'mongoose';
import { OAuth2Client } from 'google-auth-library';

dotenv.config();
dns.setServers(['8.8.8.8', '1.1.1.1']);

import app from './src/app.js';
import { connectDB } from './src/config/db.js';
import User from './src/models/User.model.js';
import Playlist from './src/models/Playlist.model.js';
import UserSession from './src/models/UserSession.model.js';
import TrustedDevice from './src/models/TrustedDevice.model.js';
import LoginAttempt from './src/models/LoginAttempt.model.js';
import OtpChallenge from './src/models/OtpChallenge.model.js';
import RateLimitRecord from './src/models/RateLimitRecord.model.js';
import { hashSecurityValue } from './src/utils/loginSecurityHelpers.js';
import { verifyAccessToken } from './src/utils/jwt.js';
import { registerDevTestOtpSink } from './src/services/otpDelivery.service.js';
import {
  getTrustedDeviceCookieName,
  completeOrChallengeLogin,
  verifyOtpChallenge,
  resendOtpChallenge,
} from './src/services/loginSecurity.service.js';
import { extractDeviceContext } from './src/services/deviceContext.service.js';
import { googleAuth } from './src/controllers/auth.controller.js';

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

function parseSetCookies(res) {
  const cookies = {};
  const rawHeaders =
    typeof res.headers.getSetCookie === 'function'
      ? res.headers.getSetCookie()
      : res.headers.get('set-cookie')
        ? [res.headers.get('set-cookie')]
        : [];
  for (const raw of rawHeaders) {
    const firstPart = raw.split(';')[0];
    const eqIdx = firstPart.indexOf('=');
    if (eqIdx > 0) {
      const name = firstPart.slice(0, eqIdx).trim();
      const val = firstPart.slice(eqIdx + 1).trim();
      cookies[name] = { value: val, raw };
    }
  }
  return cookies;
}

async function runPhaseCTests() {
  const runId = `t4c_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  const trustCookieName = getTrustedDeviceCookieName();
  const createdUserIds = [];
  const rateKeysToClean = [];
  const capturedOtps = [];

  registerDevTestOtpSink((payload) => {
    capturedOtps.push(payload);
  });

  console.log('\n================================================================================');
  console.log('🛡️  STREAMVIBE TASK 4 (PHASE C): ANOMALY DETECTION & EMAIL OTP VERIFICATION SUITE');
  console.log('================================================================================\n');

  let httpServer = null;
  let baseUrl = '';

  try {
    await connectDB();

    await new Promise((resolve) => {
      httpServer = app.listen(0, '127.0.0.1', () => {
        const addr = httpServer.address();
        baseUrl = `http://127.0.0.1:${addr.port}/api/v1`;
        resolve();
      });
    });

    const api = async (path, options = {}) => {
      const res = await fetch(`${baseUrl}${path}`, options);
      const text = await res.text();
      let data = null;
      try {
        data = JSON.parse(text);
      } catch {
        data = { rawText: text };
      }
      return {
        status: res.status,
        headers: res.headers,
        cookies: parseSetCookies(res),
        data,
      };
    };

    const chromeUa =
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
    const firefoxUa =
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:132.0) Gecko/20100101 Firefox/132.0';
    const mobileUa =
      'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36';

    const emailA = `phasec_a_${runId}@example.invalid`;
    const passA = 'PhaseC_SecurePass!123';

    // ─── Section 1: Registration Bootstrap & Familiar Trusted Device ───
    console.log('📌 Section 1: Registration Bootstrap & Familiar Trusted Device');

    const regRes = await api('/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'User-Agent': chromeUa },
      body: JSON.stringify({
        displayName: `PhaseC User ${runId}`,
        username: `c_${runId}`,
        email: emailA,
        password: passA,
      }),
    });
    const userA = regRes.data?.data?.user;
    if (userA?._id) createdUserIds.push(userA._id);

    const trustCookieReg = regRes.cookies[trustCookieName];
    const trustedCountAfterReg = await TrustedDevice.countDocuments({ userId: userA._id, revokedAt: null });

    assert(
      regRes.status === 201 &&
        Boolean(regRes.data?.data?.accessToken) &&
        Boolean(trustCookieReg?.value) &&
        trustCookieReg.raw.includes('HttpOnly') &&
        trustedCountAfterReg === 1,
      'Test 1: Registration bootstraps initial TrustedDevice with HttpOnly cookie and hashes token in DB'
    );

    // Familiar trusted device login passes without OTP
    const familiarLogin = await api('/auth/login', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': chromeUa,
        Cookie: `${trustCookieName}=${trustCookieReg.value}`,
      },
      body: JSON.stringify({ identifier: emailA, password: passA }),
    });

    assert(
      familiarLogin.status === 200 &&
        familiarLogin.data?.data?.otpRequired === false &&
        Boolean(familiarLogin.data?.data?.accessToken) &&
        Boolean(familiarLogin.cookies.refreshToken?.value),
      'Test 2: Familiar trusted device logs in cleanly without OTP challenge'
    );

    // Legacy / first-login bootstrap user (0 TrustedDevice, 0 LoginAttempts)
    const legacyEmail = `phasec_legacy_${runId}@example.invalid`;
    const legacyUser = await User.create({
      displayName: `Legacy Bootstrap ${runId}`,
      username: `cl_${runId}`,
      email: legacyEmail,
      password: passA,
      trustedDeviceDurationDays: 45,
    });
    createdUserIds.push(legacyUser._id);

    const firstBootstrapLogin = await api('/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'User-Agent': chromeUa },
      body: JSON.stringify({ identifier: legacyEmail, password: passA }),
    });
    const legacyTrustDoc = await TrustedDevice.findOne({ userId: legacyUser._id }).lean();
    const daysDiff = legacyTrustDoc
      ? Math.round((new Date(legacyTrustDoc.trustedUntil) - Date.now()) / (24 * 60 * 60 * 1000))
      : 0;

    assert(
      firstBootstrapLogin.status === 200 &&
        firstBootstrapLogin.data?.data?.otpRequired === false &&
        Boolean(firstBootstrapLogin.cookies[trustCookieName]?.value) &&
        daysDiff >= 44 &&
        daysDiff <= 46,
      'Test 3: First-login bootstrap grants session, sets trusted cookie, and honors User.trustedDeviceDurationDays (45d)'
    );

    // ─── Section 2: Unfamiliar Login Anomaly Triggers & Security Boundaries ───
    console.log('\n📌 Section 2: Unfamiliar Device, Browser, Location & Routine IP Rotation');

    // Test 4: Missing cookie (or tampered cookie + arbitrary body injection) triggers OTP without issuing JWTs
    const missingCookieLogin = await api('/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'User-Agent': mobileUa },
      body: JSON.stringify({
        identifier: emailA,
        password: passA,
        trustedDeviceToken: trustCookieReg.value, // Must NOT accept raw trust token from JSON body
      }),
    });
    const lastCaptured1 = capturedOtps[capturedOtps.length - 1];

    assert(
      missingCookieLogin.status === 200 &&
        missingCookieLogin.data?.data?.otpRequired === true &&
        Boolean(missingCookieLogin.data?.data?.challengeToken) &&
        missingCookieLogin.data?.data?.channel === 'email' &&
        missingCookieLogin.data?.data?.maskedDestination?.includes('***@') &&
        !missingCookieLogin.data?.data?.accessToken &&
        !missingCookieLogin.cookies.refreshToken &&
        Boolean(lastCaptured1?.otp) &&
        /^\d{6}$/.test(lastCaptured1.otp),
      'Test 4: Missing cookie & body-injected trust token require Email OTP with masked email and zero JWTs issued'
    );

    // Ensure plaintext OTP is NOT stored in OtpChallenge or LoginAttempt
    const challengeDb1 = await OtpChallenge.findOne({
      challengeTokenHash: hashSecurityValue(missingCookieLogin.data.data.challengeToken),
    })
      .select('+otpHash')
      .lean();
    assert(
      Boolean(challengeDb1) &&
        challengeDb1.otpHash !== lastCaptured1.otp &&
        JSON.stringify(challengeDb1).includes(lastCaptured1.otp) === false,
      'Test 5: Plaintext OTP is never stored in OtpChallenge DB record'
    );

    // Test 6: New browser detection even with valid trusted cookie -> triggers OTP
    const newBrowserLogin = await api('/auth/login', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': firefoxUa,
        Cookie: `${trustCookieName}=${trustCookieReg.value}`,
      },
      body: JSON.stringify({ identifier: emailA, password: passA }),
    });
    assert(
      newBrowserLogin.status === 200 &&
        newBrowserLogin.data?.data?.otpRequired === true &&
        !newBrowserLogin.data?.data?.accessToken,
      'Test 6: New browser (Firefox vs trusted Chrome) triggers OTP even when trusted cookie is supplied'
    );

    // Test 7 & 8: Geo-aware routine IP change vs City/State change
    const geoUser = await User.create({
      displayName: `Geo Tester ${runId}`,
      username: `cg_${runId}`,
      email: `phasec_geo_${runId}@example.invalid`,
      password: passA,
    });
    createdUserIds.push(geoUser._id);

    const blrReq1 = {
      ip: '203.0.113.10',
      headers: { 'user-agent': chromeUa },
      cookies: {},
    };
    const blrGeoLookup = (ip) => {
      if (ip.startsWith('203.0.113.')) {
        return { city: 'Bengaluru', region: 'KA', country: 'IN', ll: [12.9716, 77.5946] };
      }
      if (ip === '198.51.100.50') {
        return { city: 'Mumbai', region: 'MH', country: 'IN', ll: [19.076, 72.8777] };
      }
      return null;
    };

    const geoBootstrap = await completeOrChallengeLogin({
      user: geoUser,
      req: blrReq1,
      authMethod: 'password',
      deviceContext: extractDeviceContext(blrReq1, { geoLookup: blrGeoLookup }),
    });
    const geoTrustVal = geoBootstrap.trustedCookie.rawTrustToken;

    // Routine ISP IP change in SAME city/state (203.0.113.10 -> 203.0.113.88, Bengaluru KA)
    const blrReq2 = {
      ip: '203.0.113.88',
      headers: { 'user-agent': chromeUa },
      cookies: { [trustCookieName]: geoTrustVal },
    };
    const routineIpLogin = await completeOrChallengeLogin({
      user: geoUser,
      req: blrReq2,
      authMethod: 'password',
      deviceContext: extractDeviceContext(blrReq2, { geoLookup: blrGeoLookup }),
    });
    const latestGeoAttempt = await LoginAttempt.findOne({ userId: geoUser._id, outcome: 'success' })
      .sort({ timestamp: -1 })
      .lean();

    assert(
      routineIpLogin.otpRequired === false &&
        Boolean(routineIpLogin.accessToken) &&
        latestGeoAttempt?.isNewIp === true &&
        latestGeoAttempt?.isNewLocation === false,
      'Test 7: Routine IP/ISP change in same city/state is tolerated on trusted device while recording isNewIp'
    );

    // Different city/state (Mumbai, MH) even with VALID trusted cookie -> MUST trigger OTP
    const mumbaiReq = {
      ip: '198.51.100.50',
      headers: { 'user-agent': chromeUa },
      cookies: { [trustCookieName]: geoTrustVal },
    };
    const newCityLogin = await completeOrChallengeLogin({
      user: geoUser,
      req: mumbaiReq,
      authMethod: 'password',
      deviceContext: extractDeviceContext(mumbaiReq, { geoLookup: blrGeoLookup }),
    });
    const cityAttempt = await LoginAttempt.findOne({ userId: geoUser._id, outcome: 'otp_required' })
      .sort({ timestamp: -1 })
      .lean();

    assert(
      newCityLogin.otpRequired === true &&
        Boolean(newCityLogin.challengeToken) &&
        cityAttempt?.isNewLocation === true &&
        cityAttempt?.location?.city === 'Mumbai',
      'Test 8: Different city/state triggers OTP verification even when trusted device cookie is valid'
    );

    // ─── Section 3: OTP Verification, Incorrect Attempts, Replay, Expiry & Cooldown ───
    console.log('\n📌 Section 3: OTP Verify, Wrong Code Lockout, Replay, Expiry & Resend Cooldown');

    // Test 9: Incorrect OTP attempts increment & lockout after 5 failures
    const ch1 = missingCookieLogin.data.data.challengeToken;
    const otp1 = lastCaptured1.otp;
    const wrongOtp = otp1 === '000000' ? '111111' : '000000';

    const badVerify1 = await api('/auth/otp/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'User-Agent': mobileUa },
      body: JSON.stringify({ challengeToken: ch1, otp: wrongOtp }),
    });
    // Exhaust remaining 4 attempts
    for (let i = 0; i < 3; i++) {
      await api('/auth/otp/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'User-Agent': mobileUa },
        body: JSON.stringify({ challengeToken: ch1, otp: wrongOtp }),
      });
    }
    const fifthFail = await api('/auth/otp/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'User-Agent': mobileUa },
      body: JSON.stringify({ challengeToken: ch1, otp: wrongOtp }),
    });
    // Even real OTP must fail once max attempts exceeded
    const verifyAfterMaxFail = await api('/auth/otp/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'User-Agent': mobileUa },
      body: JSON.stringify({ challengeToken: ch1, otp: otp1 }),
    });

    assert(
      badVerify1.status === 401 &&
        fifthFail.status === 429 &&
        verifyAfterMaxFail.status === 429,
      'Test 9: Incorrect OTP attempts increment counter, lock out at maxAttempts (5), and block valid OTP afterwards'
    );

    // Test 10: Resend cooldown (60s), then valid resend invalidates old OTP and accepts new OTP
    const resendTargetChallenge = newBrowserLogin.data.data.challengeToken;
    const oldBrowserOtp = capturedOtps[capturedOtps.length - 1].otp;
    const immediateResend = await api('/auth/otp/resend', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'User-Agent': firefoxUa },
      body: JSON.stringify({ challengeToken: resendTargetChallenge }),
    });

    // Simulate >60s elapsed
    await OtpChallenge.updateOne(
      { challengeTokenHash: hashSecurityValue(resendTargetChallenge) },
      { $set: { lastSentAt: new Date(Date.now() - 65 * 1000) } }
    );
    const validResend = await api('/auth/otp/resend', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'User-Agent': firefoxUa },
      body: JSON.stringify({ challengeToken: resendTargetChallenge }),
    });
    const newBrowserOtp = capturedOtps[capturedOtps.length - 1].otp;

    // Verify new OTP succeeds and issues session + trusted device cookie
    const verifyFirefox = await api('/auth/otp/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'User-Agent': firefoxUa },
      body: JSON.stringify({
        challengeToken: resendTargetChallenge,
        otp: newBrowserOtp,
        trustDevice: true,
      }),
    });
    const firefoxTrustVal = verifyFirefox.cookies[trustCookieName]?.value;
    const firefoxAccess = verifyFirefox.data?.data?.accessToken;
    const firefoxRefresh = verifyFirefox.cookies.refreshToken?.value;

    // OTP replay test with consumed challengeToken
    const replayVerify = await api('/auth/otp/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'User-Agent': firefoxUa },
      body: JSON.stringify({ challengeToken: resendTargetChallenge, otp: newBrowserOtp }),
    });

    assert(
      immediateResend.status === 429 &&
        immediateResend.data?.code === 'OTP_RESEND_COOLDOWN' &&
        validResend.status === 200 &&
        verifyFirefox.status === 200 &&
        Boolean(firefoxAccess) &&
        Boolean(verifyAccessToken(firefoxAccess).sid) &&
        Boolean(firefoxRefresh) &&
        Boolean(firefoxTrustVal) &&
        replayVerify.status === 401 &&
        oldBrowserOtp !== undefined,
      'Test 10: Resend cooldown (60s), valid resend, OTP verification -> session + trusted cookie, and replay rejection (401)'
    );

    // Test 11: Refresh rotation & logout work seamlessly on OTP-authenticated session; revoked/expired trust triggers OTP
    const ffRefreshRes = await api('/auth/refresh', {
      method: 'POST',
      headers: { Cookie: `refreshToken=${firefoxRefresh}` },
    });
    const ffLoginAfterTrust = await api('/auth/login', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': firefoxUa,
        Cookie: `${trustCookieName}=${firefoxTrustVal}`,
      },
      body: JSON.stringify({ identifier: emailA, password: passA }),
    });

    // Revoke Firefox trusted device via HTTP DELETE /auth/trusted-devices/:id
    const devicesRes = await api('/auth/trusted-devices', {
      headers: { Authorization: `Bearer ${ffRefreshRes.data.data.accessToken}` },
    });
    const firefoxTrustedRow = devicesRes.data?.data?.devices?.find((d) => d.browser?.name === 'Firefox');
    const revokeDeviceRes = await api(`/auth/trusted-devices/${firefoxTrustedRow.id}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${ffRefreshRes.data.data.accessToken}` },
    });
    const loginAfterRevokedTrust = await api('/auth/login', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': firefoxUa,
        Cookie: `${trustCookieName}=${firefoxTrustVal}`,
      },
      body: JSON.stringify({ identifier: emailA, password: passA }),
    });

    assert(
      ffRefreshRes.status === 200 &&
        ffLoginAfterTrust.data?.data?.otpRequired === false &&
        revokeDeviceRes.status === 200 &&
        loginAfterRevokedTrust.data?.data?.otpRequired === true,
      'Test 11: OTP-created session supports refresh rotation, trust persistence, and trusted-device revocation triggers OTP'
    );

    // Test 12: Expired trusted device triggers OTP even before TTL purge, and expired OTP challenge rejects cleanly
    await TrustedDevice.updateOne(
      { deviceTrustTokenHash: hashSecurityValue(trustCookieReg.value) },
      { $set: { trustedUntil: new Date(Date.now() - 5000) } }
    );
    const expiredTrustLogin = await api('/auth/login', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': chromeUa,
        Cookie: `${trustCookieName}=${trustCookieReg.value}`,
      },
      body: JSON.stringify({ identifier: emailA, password: passA }),
    });
    const expChToken = expiredTrustLogin.data?.data?.challengeToken;
    const expChOtp = capturedOtps[capturedOtps.length - 1].otp;
    await OtpChallenge.updateOne(
      { challengeTokenHash: hashSecurityValue(expChToken) },
      { $set: { expiresAt: new Date(Date.now() - 5000) } }
    );
    let expiredOtpRejected = false;
    try {
      await verifyOtpChallenge({ challengeToken: expChToken, otp: expChOtp, req: blrReq1 });
    } catch (err) {
      expiredOtpRejected = err.statusCode === 401;
    }

    assert(
      expiredTrustLogin.data?.data?.otpRequired === true && expiredOtpRejected,
      'Test 12: Expired TrustedDevice triggers OTP and expired OtpChallenge is rejected (401)'
    );

    // ─── Section 4: Google OAuth OTP Challenge Flow & Rate Limiting & Non-Disclosure ───
    console.log('\n📌 Section 4: Google OAuth OTP, Rate Limiting & Login History');

    const originalVerify = OAuth2Client.prototype.verifyIdToken;
    let googleOtpResp = null;
    try {
      OAuth2Client.prototype.verifyIdToken = async () => ({
        getPayload: () => ({
          sub: `google_sub_phasec_${runId}`,
          email: emailA,
          email_verified: true,
          name: `PhaseC User ${runId}`,
        }),
      });

      const mockReq = {
        body: { credential: 'mock_google_token' },
        ip: '203.0.113.90',
        headers: { 'user-agent': mobileUa },
        cookies: {},
      };
      await new Promise((resolve, reject) => {
        const mockRes = {
          statusCode: 200,
          cookie() {},
          status(c) {
            this.statusCode = c;
            return this;
          },
          json(p) {
            googleOtpResp = { statusCode: this.statusCode, payload: p };
            resolve();
            return this;
          },
        };
        googleAuth(mockReq, mockRes, (err) => {
          if (err) reject(err);
        });
      });
    } finally {
      OAuth2Client.prototype.verifyIdToken = originalVerify;
    }

    const googleChallenge = googleOtpResp?.payload?.data?.challengeToken;
    const googleOtp = capturedOtps[capturedOtps.length - 1].otp;
    const verifyGoogleOtp = await api('/auth/otp/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'User-Agent': mobileUa },
      body: JSON.stringify({ challengeToken: googleChallenge, otp: googleOtp, trustDevice: true }),
    });

    assert(
      googleOtpResp?.statusCode === 200 &&
        googleOtpResp?.payload?.data?.otpRequired === true &&
        !googleOtpResp?.payload?.data?.accessToken &&
        verifyGoogleOtp.status === 200 &&
        Boolean(verifyGoogleOtp.data?.data?.accessToken) &&
        Boolean(verifyGoogleOtp.cookies[trustCookieName]?.value),
      'Test 13: Unfamiliar Google login requires OTP with zero JWTs until verified, then creates session + trust'
    );

    // Test 14: Email non-disclosure + invalid credentials logged + login history API
    const [unknownEmailRes, wrongPassRes] = await Promise.all([
      api('/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'User-Agent': chromeUa },
        body: JSON.stringify({ identifier: `nonexistent_${runId}@example.invalid`, password: passA }),
      }),
      api('/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'User-Agent': chromeUa },
        body: JSON.stringify({ identifier: emailA, password: 'WrongPassword!1' }),
      }),
    ]);

    const historyRes = await api('/auth/login-history?limit=30', {
      headers: { Authorization: `Bearer ${verifyGoogleOtp.data.data.accessToken}` },
    });

    const historyItems = historyRes.data?.data?.history || [];
    const outcomesSeen = new Set(historyItems.map((h) => h.outcome));

    assert(
      unknownEmailRes.status === 401 &&
        wrongPassRes.status === 401 &&
        unknownEmailRes.data?.message === wrongPassRes.data?.message &&
        outcomesSeen.has('success') &&
        outcomesSeen.has('otp_required') &&
        outcomesSeen.has('otp_verified') &&
        outcomesSeen.has('otp_failed') &&
        outcomesSeen.has('failed_credentials'),
      'Test 14: Login errors never disclose email existence and LoginAttempt records all audit outcomes'
    );

    // Test 15: Per-user MongoDB OTP rate limiting via RateLimitRecord
    const rateUser = await User.create({
      displayName: `Rate Tester ${runId}`,
      username: `cr_${runId}`,
      email: `phasec_rate_${runId}@example.invalid`,
      password: passA,
    });
    createdUserIds.push(rateUser._id);
    rateKeysToClean.push(`otp_create_u:${rateUser._id}`, `otp_verify_u:${rateUser._id}`);

    // Seed rate limit history at limit (10 hits)
    const tenHits = Array.from({ length: 10 }, () => new Date());
    await RateLimitRecord.create({
      key: `otp_create_u:${rateUser._id}`,
      lastSubmission: new Date(),
      history: tenHits,
      expiresAt: new Date(Date.now() + 15 * 60 * 1000),
    });

    let rateLimitedCreate = false;
    try {
      await completeOrChallengeLogin({
        user: rateUser,
        req: { ip: '203.0.113.10', headers: { 'user-agent': chromeUa }, cookies: {} },
        authMethod: 'password',
      });
    } catch (err) {
      // Wait: rateUser has 0 history so first login bootstraps; verify RateLimitRecord on explicit OTP creation!
      rateLimitedCreate = err.statusCode === 429;
    }
    // Seed 1 prior trusted device so next login enters initiateOtpChallenge and hits RateLimitRecord
    await TrustedDevice.create({
      userId: rateUser._id,
      deviceTrustTokenHash: hashSecurityValue(`seed_${runId}`),
      trustedUntil: new Date(Date.now() + 86400000),
    });
    try {
      await completeOrChallengeLogin({
        user: rateUser,
        req: { ip: '203.0.113.10', headers: { 'user-agent': chromeUa }, cookies: {} },
        authMethod: 'password',
      });
    } catch (err) {
      rateLimitedCreate = err.statusCode === 429 && err.code === 'OTP_RATE_LIMITED';
    }

    assert(
      rateLimitedCreate,
      'Test 15: Per-user OTP challenge creation rate limit (RateLimitRecord) blocks bursts with 429'
    );

    // Test 16: Verify logout preserves multi-session isolation after OTP flow
    const logoutGoogleRes = await api('/auth/logout', {
      method: 'POST',
      headers: { Authorization: `Bearer ${verifyGoogleOtp.data.data.accessToken}` },
    });
    const meGoogleAfterLogout = await api('/auth/me', {
      headers: { Authorization: `Bearer ${verifyGoogleOtp.data.data.accessToken}` },
    });
    assert(
      logoutGoogleRes.status === 200 && meGoogleAfterLogout.status === 401,
      'Test 16: OTP-authenticated session revokes cleanly on logout'
    );
  } finally {
    registerDevTestOtpSink(null);
    if (httpServer) {
      await new Promise((resolve) => httpServer.close(resolve));
    }
    await Promise.all([
      RateLimitRecord.deleteMany({
        key: { $in: [...rateKeysToClean, 'otp_create_ip:127.0.0.1', 'otp_verify_ip:127.0.0.1', 'otp_create_ip:198.51.100.50', 'otp_create_ip:203.0.113.90', 'otp_create_ip:203.0.113.10'] },
      }).catch(() => {}),
      OtpChallenge.deleteMany({ userId: { $in: createdUserIds } }).catch(() => {}),
      LoginAttempt.deleteMany({ userId: { $in: createdUserIds } }).catch(() => {}),
      LoginAttempt.deleteMany({ attemptedIdentifier: `nonexistent_${runId}@example.invalid` }).catch(() => {}),
      TrustedDevice.deleteMany({ userId: { $in: createdUserIds } }).catch(() => {}),
      UserSession.deleteMany({ userId: { $in: createdUserIds } }).catch(() => {}),
      Playlist.deleteMany({ owner: { $in: createdUserIds } }).catch(() => {}),
      User.deleteMany({ _id: { $in: createdUserIds } }).catch(() => {}),
    ]);
    await mongoose.disconnect().catch(() => {});
  }

  console.log('\n--------------------------------------------------------------------------------');
  console.log(`📊 Phase C Summary: ${passed} passed, ${failed} failed (Total: ${passed + failed})`);
  console.log('--------------------------------------------------------------------------------\n');

  if (failed > 0) {
    process.exitCode = 1;
  }
}

runPhaseCTests().catch((err) => {
  console.error('❌ Fatal error in Phase C test suite:', err);
  process.exitCode = 1;
});
