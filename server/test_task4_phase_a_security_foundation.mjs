import dns from 'dns';
import dotenv from 'dotenv';
import mongoose from 'mongoose';

dotenv.config();
dns.setServers(['8.8.8.8', '1.1.1.1']);

import { connectDB } from './src/config/db.js';
import User from './src/models/User.model.js';
import UserSession from './src/models/UserSession.model.js';
import TrustedDevice from './src/models/TrustedDevice.model.js';
import LoginAttempt from './src/models/LoginAttempt.model.js';
import OtpChallenge from './src/models/OtpChallenge.model.js';
import { hashSecurityValue, generateHashedToken } from './src/utils/loginSecurityHelpers.js';
import {
  extractAuthoritativeIp,
  normalizeIpAddress,
  parseUserAgentContext,
  lookupIpLocation,
  extractDeviceContext,
} from './src/services/deviceContext.service.js';
import {
  getKolkataTimeParts,
  getAutomaticThemeForTime,
  resolveTheme,
} from './src/services/themePolicy.service.js';

let passed = 0;
let failed = 0;

function assert(condition, testName, detail = '') {
  if (condition) {
    console.log(`  ✅ [PASS] ${testName}${detail ? ` (${detail})` : ''}`);
    passed++;
  } else {
    console.error(`  ❌ [FAIL] ${testName}${detail ? ` — ${detail}` : ''}`);
    failed++;
  }
}

async function expectValidationReject(doc, label) {
  let rejected = false;
  try {
    await doc.validate();
  } catch (err) {
    rejected = err?.name === 'ValidationError';
  }
  assert(rejected, label);
}

async function runPhaseATests() {
  const runId = `t4a_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  const createdUserIds = [];
  const createdSessionIds = [];
  const createdDeviceIds = [];
  const createdAttemptIds = [];
  const createdOtpIds = [];

  console.log('\n================================================================================');
  console.log('🔐 STREAMVIBE TASK 4 (PHASE A): SECURITY MODELS, DEVICE CONTEXT & THEME POLICY');
  console.log('================================================================================\n');

  try {
    // ─── Section 1: Theme Policy Boundary & Override Tests (Pure) ───
    console.log('📌 Section 1: Theme Policy (Asia/Kolkata Boundaries & Manual Overrides)');

    const d0459 = new Date('2026-12-06T04:59:00+05:30');
    const d0500 = new Date('2026-12-06T05:00:00+05:30');
    const d1159 = new Date('2026-12-06T11:59:59+05:30');
    const d1200 = new Date('2026-12-06T12:00:00+05:30');

    const t0459 = getKolkataTimeParts(d0459);
    const t0500 = getKolkataTimeParts(d0500);
    const t1159 = getKolkataTimeParts(d1159);
    const t1200 = getKolkataTimeParts(d1200);

    assert(
      t0459.timeString === '04:59' && getAutomaticThemeForTime(d0459) === 'dark',
      'Test 1: 04:59 Asia/Kolkata resolves to dark theme'
    );
    assert(
      t0500.timeString === '05:00' && getAutomaticThemeForTime(d0500) === 'light',
      'Test 2: 05:00 Asia/Kolkata (inclusive start) resolves to light theme'
    );
    assert(
      t1159.timeString === '11:59' && getAutomaticThemeForTime(d1159) === 'light',
      'Test 3: 11:59 Asia/Kolkata resolves to light theme'
    );
    assert(
      t1200.timeString === '12:00' && getAutomaticThemeForTime(d1200) === 'dark',
      'Test 4: 12:00 Asia/Kolkata (exclusive end) resolves to dark theme'
    );

    const manualLightAtNight = resolveTheme({ themePreference: 'light', date: d0459 });
    const manualDarkAtMorning = resolveTheme({ themePreference: 'dark', date: d0500 });
    const autoAtMorning = resolveTheme({ themePreference: 'auto', date: d0500 });
    const autoAtNoon = resolveTheme({ themePreference: 'auto', date: d1200 });

    assert(
      manualLightAtNight.activeTheme === 'light' &&
        manualLightAtNight.isManualOverride === true &&
        manualDarkAtMorning.activeTheme === 'dark' &&
        manualDarkAtMorning.isManualOverride === true &&
        autoAtMorning.activeTheme === 'light' &&
        autoAtMorning.isManualOverride === false &&
        autoAtNoon.activeTheme === 'dark',
      'Test 5: Manual light/dark overrides automatic time schedule while auto follows schedule'
    );

    // ─── Section 2: Device Context, IP Normalization & Geo Fallbacks ───
    console.log('\n📌 Section 2: deviceContext.service.js (UA, IP Normalization & Geo Fallbacks)');

    const desktopUa =
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.6778.85 Safari/537.36';
    const mobileUa =
      'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36';

    const parsedDesktop = parseUserAgentContext(desktopUa);
    const parsedMobile = parseUserAgentContext(mobileUa);
    const parsedEmpty = parseUserAgentContext('');

    assert(
      parsedDesktop.browser.name === 'Chrome' &&
        parsedDesktop.browser.version.startsWith('131.') &&
        parsedDesktop.os.name === 'Windows' &&
        parsedDesktop.device.type === 'desktop',
      'Test 6: Desktop Chrome UA parses browser+version, OS+version, and desktop type',
      `${parsedDesktop.browser.name} ${parsedDesktop.browser.version} / ${parsedDesktop.os.name} ${parsedDesktop.os.version}`
    );
    assert(
      parsedMobile.device.type === 'mobile' &&
        parsedMobile.device.model.includes('Pixel 8') &&
        parsedMobile.os.name === 'Android',
      'Test 7: Mobile Android UA extracts mobile device type and model',
      `${parsedMobile.device.type} / ${parsedMobile.device.model}`
    );
    assert(
      parsedEmpty.browser.name === 'Unknown' &&
        parsedEmpty.browser.version === '' &&
        parsedEmpty.os.name === 'Unknown' &&
        parsedEmpty.device.type === 'unknown' &&
        parsedEmpty.device.model === '',
      'Test 8: Missing/empty User-Agent degrades gracefully without throwing'
    );

    const spoofAttemptReq = {
      ip: '::ffff:203.0.113.42',
      headers: {
        'user-agent': mobileUa,
        'x-forwarded-for': '198.51.100.99',
        'x-real-ip': '198.51.100.77',
        'x-client-ip': '198.51.100.88',
        'cf-ipcountry': 'ZZ',
        'x-geo-city': 'SpoofCity',
      },
    };
    const authIp = extractAuthoritativeIp(spoofAttemptReq);
    const loopbackContext = extractDeviceContext({
      ip: '::1',
      headers: {},
    });
    const unavailableGeoContext = extractDeviceContext(spoofAttemptReq, {
      geoLookup: () => null,
    });
    const mockedGeoContext = extractDeviceContext(spoofAttemptReq, {
      geoLookup: (ip) =>
        ip === '203.0.113.42'
          ? { city: 'Bengaluru', region: 'KA', country: 'IN', ll: [12.9716, 77.5946] }
          : null,
    });

    assert(
      authIp === '203.0.113.42' &&
        normalizeIpAddress('[2001:db8::1]:443') === '2001:db8::1' &&
        unavailableGeoContext.ipAddress === '203.0.113.42' &&
        unavailableGeoContext.location.city === 'Unknown' &&
        unavailableGeoContext.location.approximateLocation === 'Unavailable' &&
        loopbackContext.location.available === false &&
        mockedGeoContext.location.city === 'Bengaluru' &&
        mockedGeoContext.location.state === 'KA' &&
        mockedGeoContext.location.country === 'IN',
      'Test 9: Express req.ip is normalized, forged IP/location headers are ignored, and unavailable geolocation falls back cleanly'
    );

    // ─── Section 3: MongoDB Models, Validation & Index Enforcement ───
    console.log('\n📌 Section 3: User Extensions, New Models, Validation & Indexes');

    await connectDB();
    await Promise.all([
      UserSession.syncIndexes(),
      TrustedDevice.syncIndexes(),
      LoginAttempt.syncIndexes(),
      OtpChallenge.syncIndexes(),
    ]);

    const user = await User.create({
      displayName: `PhaseA User ${runId}`,
      username: `u_${runId}`,
      email: `u_${runId}@example.invalid`,
      password: 'Password!1234',
    });
    createdUserIds.push(user._id);

    const publicProfile = user.toPublicProfile();
    assert(
      user.themePreference === 'auto' &&
        user.activeTheme === 'dark' &&
        user.trustedDeviceDurationDays === 30 &&
        user.phoneNumber === null &&
        user.isPhoneVerified === false &&
        publicProfile.username === user.username &&
        publicProfile.phoneNumber === undefined,
      'Test 10: User model sets Phase A security defaults while preserving existing public profile behaviour'
    );

    await expectValidationReject(
      new User({
        displayName: 'Bad Theme',
        username: `badtheme_${runId}`,
        email: `badtheme_${runId}@example.invalid`,
        password: 'Password!1234',
        themePreference: 'neon',
      }),
      'Test 11a: Rejects invalid User.themePreference enum value'
    );
    await expectValidationReject(
      new User({
        displayName: 'Bad Duration',
        username: `baddur_${runId}`,
        email: `baddur_${runId}@example.invalid`,
        password: 'Password!1234',
        trustedDeviceDurationDays: 365,
      }),
      'Test 11b: Rejects trustedDeviceDurationDays above configured max (90)'
    );
    await expectValidationReject(
      new User({
        displayName: 'Bad Phone',
        username: `badphone_${runId}`,
        email: `badphone_${runId}@example.invalid`,
        password: 'Password!1234',
        phoneNumber: 'not-a-phone',
      }),
      'Test 11c: Rejects malformed non-E.164 phoneNumber'
    );

    const { rawToken: rawRefresh, tokenHash: refreshHash } = generateHashedToken();
    const { rawToken: rawTrust, tokenHash: trustHash } = generateHashedToken();
    const { rawToken: rawChallenge, tokenHash: challengeHash } = generateHashedToken();
    const otpHash = hashSecurityValue('482910', runId);

    const sessionDoc = await UserSession.create({
      userId: user._id,
      sid: `sid_${runId}`,
      refreshTokenHash: refreshHash,
      browser: mockedGeoContext.browser,
      os: mockedGeoContext.os,
      device: mockedGeoContext.device,
      ipAddress: mockedGeoContext.ipAddress,
      location: mockedGeoContext.location,
      themeAtLogin: 'light',
      expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
    });
    createdSessionIds.push(sessionDoc._id);

    const trustedDoc = await TrustedDevice.create({
      userId: user._id,
      deviceTrustTokenHash: trustHash,
      deviceLabel: mockedGeoContext.deviceLabel,
      browser: mockedGeoContext.browser,
      os: mockedGeoContext.os,
      device: mockedGeoContext.device,
      trustedIp: mockedGeoContext.ipAddress,
      location: mockedGeoContext.location,
      trustedUntil: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
    });
    createdDeviceIds.push(trustedDoc._id);

    const attemptDoc = await LoginAttempt.create({
      userId: user._id,
      attemptedIdentifier: user.email,
      authMethod: 'password',
      outcome: 'otp_required',
      ipAddress: mockedGeoContext.ipAddress,
      browser: mockedGeoContext.browser,
      os: mockedGeoContext.os,
      device: mockedGeoContext.device,
      location: mockedGeoContext.location,
      isNewDevice: true,
      isNewBrowser: true,
      isNewIp: true,
      isNewLocation: true,
    });
    createdAttemptIds.push(attemptDoc._id);

    const otpDoc = await OtpChallenge.create({
      userId: user._id,
      otpHash,
      challengeTokenHash: challengeHash,
      channel: 'email',
      maskedDestination: 'u***@example.invalid',
      expiresAt: new Date(Date.now() + 10 * 60 * 1000),
    });
    createdOtpIds.push(otpDoc._id);

    // Verify hashes are stored instead of plaintext & default queries hide secret hashes
    const queriedSession = await UserSession.findById(sessionDoc._id).lean();
    const queriedTrust = await TrustedDevice.findById(trustedDoc._id).lean();
    const queriedOtp = await OtpChallenge.findById(otpDoc._id).lean();

    assert(
      queriedSession &&
        queriedSession.refreshTokenHash === undefined &&
        queriedTrust.deviceTrustTokenHash === undefined &&
        queriedOtp.otpHash === undefined &&
        queriedOtp.challengeTokenHash === undefined &&
        refreshHash !== rawRefresh &&
        trustHash !== rawTrust &&
        challengeHash !== rawChallenge,
      'Test 12: Secret hashes are excluded from default queries and never stored as plaintext'
    );

    // Duplicate unique index assertions
    let dupSidRejected = false;
    try {
      await UserSession.create({
        userId: user._id,
        sid: `sid_${runId}`,
        refreshTokenHash: hashSecurityValue('other_refresh'),
        expiresAt: new Date(Date.now() + 60000),
      });
    } catch (err) {
      dupSidRejected = err?.code === 11000;
    }

    let dupTrustRejected = false;
    try {
      await TrustedDevice.create({
        userId: user._id,
        deviceTrustTokenHash: trustHash,
        trustedUntil: new Date(Date.now() + 60000),
      });
    } catch (err) {
      dupTrustRejected = err?.code === 11000;
    }

    let dupChallengeRejected = false;
    try {
      await OtpChallenge.create({
        userId: user._id,
        otpHash: hashSecurityValue('999999'),
        challengeTokenHash: challengeHash,
        channel: 'sms',
        maskedDestination: '+91******3210',
        expiresAt: new Date(Date.now() + 60000),
      });
    } catch (err) {
      dupChallengeRejected = err?.code === 11000;
    }

    assert(
      dupSidRejected && dupTrustRejected && dupChallengeRejected,
      'Test 13: Unique indexes enforce uniqueness on UserSession.sid, TrustedDevice.deviceTrustTokenHash, and OtpChallenge.challengeTokenHash'
    );

    // Verify TTL indexes exist in MongoDB
    const [sessionIdx, trustIdx, attemptIdx, otpIdx] = await Promise.all([
      UserSession.collection.indexes(),
      TrustedDevice.collection.indexes(),
      LoginAttempt.collection.indexes(),
      OtpChallenge.collection.indexes(),
    ]);

    const hasSessionTtl = sessionIdx.some((i) => i.key?.expiresAt === 1 && i.expireAfterSeconds === 0);
    const hasTrustTtl = trustIdx.some((i) => i.key?.trustedUntil === 1 && i.expireAfterSeconds === 0);
    const hasAttemptTtl = attemptIdx.some(
      (i) => i.key?.timestamp === 1 && Number(i.expireAfterSeconds) > 0
    );
    const hasOtpTtl = otpIdx.some((i) => i.key?.expiresAt === 1 && i.expireAfterSeconds === 0);

    assert(
      hasSessionTtl && hasTrustTtl && hasAttemptTtl && hasOtpTtl,
      'Test 14: TTL indexes are created on UserSession, TrustedDevice, LoginAttempt, and OtpChallenge'
    );
  } finally {
    await Promise.all([
      OtpChallenge.deleteMany({ _id: { $in: createdOtpIds } }).catch(() => {}),
      LoginAttempt.deleteMany({ _id: { $in: createdAttemptIds } }).catch(() => {}),
      TrustedDevice.deleteMany({ _id: { $in: createdDeviceIds } }).catch(() => {}),
      UserSession.deleteMany({ _id: { $in: createdSessionIds } }).catch(() => {}),
      User.deleteMany({ _id: { $in: createdUserIds } }).catch(() => {}),
    ]);
    await mongoose.disconnect().catch(() => {});
  }

  console.log('\n--------------------------------------------------------------------------------');
  console.log(`📊 Phase A Summary: ${passed} passed, ${failed} failed (Total: ${passed + failed})`);
  console.log('--------------------------------------------------------------------------------\n');

  if (failed > 0) {
    process.exitCode = 1;
  }
}

runPhaseATests().catch((err) => {
  console.error('❌ Fatal error in Phase A test suite:', err);
  process.exitCode = 1;
});
