import dns from 'dns';
import dotenv from 'dotenv';
import mongoose from 'mongoose';
import { OAuth2Client } from 'google-auth-library';

dotenv.config();
dns.setServers(['8.8.8.8', '1.1.1.1']);

import { connectDB } from './src/config/db.js';
import User from './src/models/User.model.js';
import Playlist from './src/models/Playlist.model.js';
import UserSession from './src/models/UserSession.model.js';
import TrustedDevice from './src/models/TrustedDevice.model.js';
import LoginAttempt from './src/models/LoginAttempt.model.js';
import Video from './src/models/Video.model.js';
import VideoDownload from './src/models/VideoDownload.model.js';
import { generateRefreshToken, verifyAccessToken, verifyRefreshToken } from './src/utils/jwt.js';
import { hashSecurityValue } from './src/utils/loginSecurityHelpers.js';
import { extractDeviceContext } from './src/services/deviceContext.service.js';
import { issueTrustedDevice } from './src/services/loginSecurity.service.js';
import { googleAuth } from './src/controllers/auth.controller.js';

const BASE_URL = 'http://localhost:5000/api/v1';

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

function extractRefreshCookieValue(setCookieHeader) {
  if (!setCookieHeader) return null;
  const match = setCookieHeader.match(/refreshToken=([^;]+)/);
  return match ? match[1] : null;
}

function extractTrustCookieValue(setCookieHeader) {
  if (!setCookieHeader) return null;
  const match = setCookieHeader.match(/sv_trusted_device=([^;]+)/);
  return match ? match[1] : null;
}

async function httpJson(path, options = {}) {
  const res = await fetch(`${BASE_URL}${path}`, options);
  const text = await res.text();
  let data = null;
  try {
    data = JSON.parse(text);
  } catch {
    data = { rawText: text };
  }
  return { status: res.status, headers: res.headers, data };
}

async function runPhaseBTests() {
  const runId = `t4b_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  const createdUserIds = [];
  const createdVideoIds = [];
  const createdDownloadIds = [];

  console.log('\n================================================================================');
  console.log('🔑 STREAMVIBE TASK 4 (PHASE B): MULTI-SESSION & JWT SESSION MANAGEMENT SUITE');
  console.log('================================================================================\n');

  try {
    await connectDB();

    const userEmail = `phaseb_${runId}@example.invalid`;
    const userPass = 'PhaseB_StrongPass!123';
    const otherEmail = `phaseb_other_${runId}@example.invalid`;

    // ─── Section 1: Registration + Multi-Device Login & Token Hashing ───
    console.log('📌 Section 1: Multi-Device Sessions, Hashed Refresh Tokens & sid Claims');

    const chromeUa = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0.0.0 Safari/537.36';
    const iphoneSafariUa =
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 Version/17.5 Mobile/15E148 Safari/604.1';

    const regRes = await httpJson('/auth/register', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': chromeUa,
      },
      body: JSON.stringify({
        displayName: `PhaseB User ${runId}`,
        username: `u_${runId}`,
        email: userEmail,
        password: userPass,
      }),
    });
    const userId = regRes.data?.data?.user?._id;
    if (userId) createdUserIds.push(userId);
    const chromeTrustVal = extractTrustCookieValue(regRes.headers.get('set-cookie'));

    const otherRegRes = await httpJson('/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        displayName: `PhaseB Other ${runId}`,
        username: `o_${runId}`,
        email: otherEmail,
        password: userPass,
      }),
    });
    const otherUserId = otherRegRes.data?.data?.user?._id;
    if (otherUserId) createdUserIds.push(otherUserId);
    const otherAccessToken = otherRegRes.data?.data?.accessToken;

    // Issue trusted device fixture for Device B (Mobile Safari) as a previously verified second device
    const userDocForTrust = await User.findById(userId).lean();
    const deviceBTrust = await issueTrustedDevice({
      user: userDocForTrust,
      deviceContext: extractDeviceContext({
        ip: '127.0.0.1',
        headers: { 'user-agent': iphoneSafariUa },
      }),
    });

    // Login from Device A (Desktop Chrome) and Device B (Mobile Safari)
    const loginA = await httpJson('/auth/login', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': chromeUa,
        Cookie: `sv_trusted_device=${chromeTrustVal}`,
      },
      body: JSON.stringify({ identifier: userEmail, password: userPass }),
    });
    const tokenA = loginA.data?.data?.accessToken;
    const refreshA = extractRefreshCookieValue(loginA.headers.get('set-cookie'));
    const decodedAccessA = verifyAccessToken(tokenA);
    const decodedRefreshA = verifyRefreshToken(refreshA);

    const loginB = await httpJson('/auth/login', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': iphoneSafariUa,
        Cookie: `sv_trusted_device=${deviceBTrust.rawTrustToken}`,
      },
      body: JSON.stringify({ identifier: userEmail, password: userPass }),
    });
    const tokenB = loginB.data?.data?.accessToken;
    const refreshB = extractRefreshCookieValue(loginB.headers.get('set-cookie'));
    const decodedAccessB = verifyAccessToken(tokenB);
    const decodedRefreshB = verifyRefreshToken(refreshB);

    const sessionADoc = await UserSession.findOne({ sid: decodedAccessA.sid }).select('+refreshTokenHash').lean();
    const sessionBDoc = await UserSession.findOne({ sid: decodedAccessB.sid }).select('+refreshTokenHash').lean();
    const userDbDoc = await User.findById(userId).select('+refreshToken').lean();

    assert(
      loginA.status === 200 &&
        loginB.status === 200 &&
        decodedAccessA.sid &&
        decodedAccessB.sid &&
        decodedAccessA.sid !== decodedAccessB.sid &&
        decodedRefreshA.sid === decodedAccessA.sid &&
        decodedRefreshB.sid === decodedAccessB.sid &&
        Boolean(sessionADoc) &&
        Boolean(sessionBDoc) &&
        sessionADoc.refreshTokenHash === hashSecurityValue(refreshA) &&
        sessionBDoc.refreshTokenHash === hashSecurityValue(refreshB) &&
        sessionADoc.refreshTokenHash !== refreshA &&
        !userDbDoc.refreshToken,
      'Test 1: Dual device logins create independent UserSession records with unique sid and SHA-256 hashed refresh tokens only'
    );

    const [meA, meB, sessionsListA] = await Promise.all([
      httpJson('/auth/me', { headers: { Authorization: `Bearer ${tokenA}` } }),
      httpJson('/auth/me', { headers: { Authorization: `Bearer ${tokenB}` } }),
      httpJson('/auth/sessions', { headers: { Authorization: `Bearer ${tokenA}` } }),
    ]);

    assert(
      meA.status === 200 &&
        meB.status === 200 &&
        sessionsListA.status === 200 &&
        sessionsListA.data?.data?.sessions?.length >= 3 &&
        sessionsListA.data.data.sessions.every((s) => s.refreshTokenHash === undefined) &&
        sessionsListA.data.data.sessions.some((s) => s.sid === decodedAccessA.sid && s.isCurrent) &&
        sessionsListA.data.data.sessions.some((s) => s.sid === decodedAccessB.sid && !s.isCurrent),
      'Test 2: Both devices authenticate concurrently and /auth/sessions hides refresh hashes while marking current sid'
    );

    // ─── Section 2: Isolated Single-Session Logout vs Device B ───
    console.log('\n📌 Section 2: Isolated Single-Session Logout');

    const logoutA = await httpJson('/auth/logout', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${tokenA}`,
        Cookie: `refreshToken=${refreshA}`,
      },
    });

    const [meAAfterLogout, refreshAAfterLogout, meBAfterLogoutA, refreshBAfterLogoutA] = await Promise.all([
      httpJson('/auth/me', { headers: { Authorization: `Bearer ${tokenA}` } }),
      httpJson('/auth/refresh', {
        method: 'POST',
        headers: { Cookie: `refreshToken=${refreshA}` },
      }),
      httpJson('/auth/me', { headers: { Authorization: `Bearer ${tokenB}` } }),
      httpJson('/auth/refresh', {
        method: 'POST',
        headers: { Cookie: `refreshToken=${refreshB}` },
      }),
    ]);

    const rotatedTokenB = refreshBAfterLogoutA.data?.data?.accessToken;
    const rotatedRefreshB = extractRefreshCookieValue(refreshBAfterLogoutA.headers.get('set-cookie'));

    assert(
      logoutA.status === 200 &&
        meAAfterLogout.status === 401 &&
        refreshAAfterLogout.status === 401 &&
        meBAfterLogoutA.status === 200 &&
        refreshBAfterLogoutA.status === 200 &&
        Boolean(rotatedTokenB) &&
        Boolean(rotatedRefreshB) &&
        rotatedRefreshB !== refreshB,
      'Test 3: Logging out Device A revokes session A only; Device B remains active and rotates refresh token'
    );

    // ─── Section 3: Refresh Token Replay Detection & Ownership-Scoped Revocation ───
    console.log('\n📌 Section 3: Refresh Token Rotation, Replay Detection & Session Revocation');

    // Attempt to replay old pre-rotation refreshB
    const replayOldB = await httpJson('/auth/refresh', {
      method: 'POST',
      headers: { Cookie: `refreshToken=${refreshB}` },
    });
    // Replay detection must reject AND revoke compromised session B
    const meBAfterReplay = await httpJson('/auth/me', {
      headers: { Authorization: `Bearer ${rotatedTokenB}` },
    });
    const refreshNewBAfterReplay = await httpJson('/auth/refresh', {
      method: 'POST',
      headers: { Cookie: `refreshToken=${rotatedRefreshB}` },
    });

    assert(
      replayOldB.status === 401 &&
        meBAfterReplay.status === 401 &&
        refreshNewBAfterReplay.status === 401,
      'Test 4: Replaying old refresh token returns 401 and revokes the compromised session'
    );

    // Login Device C and test explicit session revocation + cross-user IDOR protection
    const loginC = await httpJson('/auth/login', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': chromeUa,
        Cookie: `sv_trusted_device=${chromeTrustVal}`,
      },
      body: JSON.stringify({ identifier: userEmail, password: userPass }),
    });
    const tokenC = loginC.data?.data?.accessToken;
    const sidC = verifyAccessToken(tokenC).sid;
    const refreshC = extractRefreshCookieValue(loginC.headers.get('set-cookie'));

    const crossUserRevoke = await httpJson(`/auth/sessions/${sidC}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${otherAccessToken}` },
    });
    const selfRevokeC = await httpJson(`/auth/sessions/${sidC}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${tokenC}` },
    });
    const meCAfterRevoke = await httpJson('/auth/me', {
      headers: { Authorization: `Bearer ${tokenC}` },
    });
    const refreshCAfterRevoke = await httpJson('/auth/refresh', {
      method: 'POST',
      headers: { Cookie: `refreshToken=${refreshC}` },
    });

    assert(
      crossUserRevoke.status === 404 &&
        selfRevokeC.status === 200 &&
        meCAfterRevoke.status === 401 &&
        refreshCAfterRevoke.status === 401,
      'Test 5: Cross-user session revocation is denied (404) and revoking session C blocks all further C tokens (401)'
    );

    // ─── Section 4: Explicit Expired Session Validation (Independently of TTL) ───
    console.log('\n📌 Section 4: Explicit Session Expiry Validation & Logout-All');

    const loginD = await httpJson('/auth/login', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': chromeUa,
        Cookie: `sv_trusted_device=${chromeTrustVal}`,
      },
      body: JSON.stringify({ identifier: userEmail, password: userPass }),
    });
    const tokenD = loginD.data?.data?.accessToken;
    const sidD = verifyAccessToken(tokenD).sid;
    const refreshD = extractRefreshCookieValue(loginD.headers.get('set-cookie'));

    // Force DB expiresAt into the past while doc remains present in MongoDB
    await UserSession.updateOne(
      { sid: sidD },
      { $set: { expiresAt: new Date(Date.now() - 10 * 1000) } }
    );

    const meDExpired = await httpJson('/auth/me', {
      headers: { Authorization: `Bearer ${tokenD}` },
    });
    const refreshDExpired = await httpJson('/auth/refresh', {
      method: 'POST',
      headers: { Cookie: `refreshToken=${refreshD}` },
    });

    assert(
      meDExpired.status === 401 && refreshDExpired.status === 401,
      'Test 6: Explicitly rejects expired UserSession even before MongoDB TTL deletes the document'
    );

    // Login E & F, then logout-all
    const loginE = await httpJson('/auth/login', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': chromeUa,
        Cookie: `sv_trusted_device=${chromeTrustVal}`,
      },
      body: JSON.stringify({ identifier: userEmail, password: userPass }),
    });
    const loginF = await httpJson('/auth/login', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': chromeUa,
        Cookie: `sv_trusted_device=${chromeTrustVal}`,
      },
      body: JSON.stringify({ identifier: userEmail, password: userPass }),
    });
    const tokenE = loginE.data?.data?.accessToken;
    const tokenF = loginF.data?.data?.accessToken;

    const logoutAllRes = await httpJson('/auth/logout-all', {
      method: 'POST',
      headers: { Authorization: `Bearer ${tokenE}` },
    });
    const [meEAfterAll, meFAfterAll] = await Promise.all([
      httpJson('/auth/me', { headers: { Authorization: `Bearer ${tokenE}` } }),
      httpJson('/auth/me', { headers: { Authorization: `Bearer ${tokenF}` } }),
    ]);

    assert(
      logoutAllRes.status === 200 &&
        logoutAllRes.data?.data?.revokedCount >= 2 &&
        meEAfterAll.status === 401 &&
        meFAfterAll.status === 401,
      'Test 7: POST /auth/logout-all revokes all active sessions across devices'
    );

    // ─── Section 5: Legacy Refresh Compatibility & Download Token Isolation ───
    console.log('\n📌 Section 5: Legacy Refresh Migration & Download Token Isolation');

    const legacyRefresh = generateRefreshToken({ _id: userId });
    await User.updateOne({ _id: userId }, { $set: { refreshToken: legacyRefresh } });

    const legacyRefreshRes = await httpJson('/auth/refresh', {
      method: 'POST',
      headers: { Cookie: `refreshToken=${legacyRefresh}` },
    });
    const migratedAccess = legacyRefreshRes.data?.data?.accessToken;
    const migratedSid = migratedAccess ? verifyAccessToken(migratedAccess).sid : null;
    const userAfterLegacyMigration = await User.findById(userId).select('+refreshToken').lean();
    const legacyReplayRes = await httpJson('/auth/refresh', {
      method: 'POST',
      headers: { Cookie: `refreshToken=${legacyRefresh}` },
    });

    assert(
      legacyRefreshRes.status === 200 &&
        Boolean(migratedSid) &&
        !userAfterLegacyMigration.refreshToken &&
        legacyReplayRes.status === 401,
      'Test 8: Legacy pre-Phase-B refresh token upgrades seamlessly to UserSession and prevents replay'
    );

    // Download token isolation: download tokens MUST NEVER authenticate general endpoints
    const tempVideo = await Video.create({
      title: `PhaseB DL Video ${runId}`,
      description: 'Test',
      videoFile: {
        url: 'https://res.cloudinary.com/demo/video/upload/sample.mp4',
        duration: 30,
      },
      thumbnail: {
        url: 'https://res.cloudinary.com/demo/image/upload/sample.jpg',
      },
      owner: userId,
      source: 'cloudinary',
      sourceType: 'cloudinary',
    });
    createdVideoIds.push(tempVideo._id);

    const dlToken = `dl_sec_${runId}_testtoken`;
    const tempDl = await VideoDownload.create({
      user: userId,
      video: tempVideo._id,
      status: 'pending',
      quotaDate: '2026-12-06',
      subscriptionPlan: 'free',
      sessionToken: dlToken,
      sessionExpiresAt: new Date(Date.now() + 15 * 60 * 1000),
      fileSize: 1024,
    });
    createdDownloadIds.push(tempDl._id);

    const [dlAuthMeScheme, dlAuthBearer, dlAuthHeader, dlQuotaHeader] = await Promise.all([
      httpJson('/auth/me', { headers: { Authorization: `DownloadToken ${dlToken}` } }),
      httpJson('/auth/me', { headers: { Authorization: `Bearer ${dlToken}` } }),
      httpJson('/auth/me', { headers: { 'X-Download-Token': dlToken } }),
      httpJson('/downloads/quota', { headers: { Authorization: `DownloadToken ${dlToken}` } }),
    ]);

    assert(
      dlAuthMeScheme.status === 401 &&
        dlAuthBearer.status === 401 &&
        dlAuthHeader.status === 401 &&
        dlQuotaHeader.status === 401,
      'Test 9: Download session tokens are strictly rejected (401) on user authentication & non-streaming endpoints'
    );

    // ─── Section 6: Google OAuth Multi-Session Verification ───
    console.log('\n📌 Section 6: Google Authentication Multi-Session Integration');

    const badGoogleRes = await httpJson('/auth/google', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ credential: 'invalid.google.idtoken' }),
    });

    const originalVerifyIdToken = OAuth2Client.prototype.verifyIdToken;
    let googleControllerResult = null;
    try {
      OAuth2Client.prototype.verifyIdToken = async () => ({
        getPayload: () => ({
          sub: `google_sub_${runId}`,
          email: userEmail,
          email_verified: true,
          name: `PhaseB Google ${runId}`,
        }),
      });

      const firefoxUa = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5) Firefox/132.0';
      const firefoxTrust = await issueTrustedDevice({
        user: userDocForTrust,
        deviceContext: extractDeviceContext({
          ip: '203.0.113.55',
          headers: { 'user-agent': firefoxUa },
        }),
      });
      const mockReq = {
        body: { credential: 'mock_google_id_token' },
        ip: '203.0.113.55',
        headers: {
          'user-agent': firefoxUa,
        },
        cookies: {
          sv_trusted_device: firefoxTrust.rawTrustToken,
        },
      };
      await new Promise((resolve, reject) => {
        const mockRes = {
          statusCode: 200,
          cookies: {},
          cookie(name, val) {
            this.cookies[name] = val;
          },
          status(code) {
            this.statusCode = code;
            return this;
          },
          json(payload) {
            googleControllerResult = { statusCode: this.statusCode, payload, cookies: this.cookies };
            resolve();
            return this;
          },
        };
        googleAuth(mockReq, mockRes, (err) => {
          if (err) reject(err);
        });
      });
    } finally {
      OAuth2Client.prototype.verifyIdToken = originalVerifyIdToken;
    }

    const googleAccessToken = googleControllerResult?.payload?.data?.accessToken;
    const googleRefresh = googleControllerResult?.cookies?.refreshToken;
    const googleSid = googleAccessToken ? verifyAccessToken(googleAccessToken).sid : null;
    const [googleMeRes, googleSessionDoc] = await Promise.all([
      httpJson('/auth/me', { headers: { Authorization: `Bearer ${googleAccessToken}` } }),
      UserSession.findOne({ sid: googleSid }).select('+refreshTokenHash').lean(),
    ]);

    assert(
      badGoogleRes.status === 401 &&
        googleControllerResult?.statusCode === 200 &&
        Boolean(googleSid) &&
        googleSid !== migratedSid &&
        Boolean(googleSessionDoc) &&
        googleSessionDoc.refreshTokenHash === hashSecurityValue(googleRefresh) &&
        googleMeRes.status === 200,
      'Test 10: Google auth validates tokens, rejects invalid tokens (401), creates an independent UserSession, and passes /auth/me',
      `badGoogle=${badGoogleRes.status}, ctrlStatus=${googleControllerResult?.statusCode}, hasSid=${Boolean(googleSid)}, hasDoc=${Boolean(googleSessionDoc)}, hashMatch=${googleSessionDoc?.refreshTokenHash === hashSecurityValue(googleRefresh || 'x')}, meStatus=${googleMeRes.status}`
    );
  } finally {
    await Promise.all([
      VideoDownload.deleteMany({ _id: { $in: createdDownloadIds } }).catch(() => {}),
      Video.deleteMany({ _id: { $in: createdVideoIds } }).catch(() => {}),
      Playlist.deleteMany({ owner: { $in: createdUserIds } }).catch(() => {}),
      LoginAttempt.deleteMany({ userId: { $in: createdUserIds } }).catch(() => {}),
      TrustedDevice.deleteMany({ userId: { $in: createdUserIds } }).catch(() => {}),
      UserSession.deleteMany({ userId: { $in: createdUserIds } }).catch(() => {}),
      User.deleteMany({ _id: { $in: createdUserIds } }).catch(() => {}),
    ]);
    await mongoose.disconnect().catch(() => {});
  }

  console.log('\n--------------------------------------------------------------------------------');
  console.log(`📊 Phase B Summary: ${passed} passed, ${failed} failed (Total: ${passed + failed})`);
  console.log('--------------------------------------------------------------------------------\n');

  if (failed > 0) {
    process.exitCode = 1;
  }
}

runPhaseBTests().catch((err) => {
  console.error('❌ Fatal error in Phase B test suite:', err);
  process.exitCode = 1;
});
