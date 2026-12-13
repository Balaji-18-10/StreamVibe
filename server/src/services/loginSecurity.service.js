import User from '../models/User.model.js';
import TrustedDevice from '../models/TrustedDevice.model.js';
import LoginAttempt from '../models/LoginAttempt.model.js';
import OtpChallenge from '../models/OtpChallenge.model.js';
import RateLimitRecord from '../models/RateLimitRecord.model.js';
import {
  hashSecurityValue,
  generateHashedToken,
} from '../utils/loginSecurityHelpers.js';
import { extractDeviceContext } from './deviceContext.service.js';
import { createUserSession } from './session.service.js';
import {
  generateSixDigitOtp,
  hashOtpCode,
  verifyOtpCodeConstantTime,
  maskEmailAddress,
  deliverEmailOtp,
} from './otpDelivery.service.js';

const RATE_WINDOW_MS = 15 * 60 * 1000;

export function getTrustedDeviceCookieName() {
  return (process.env.TRUSTED_DEVICE_COOKIE_NAME || 'sv_trusted_device').trim();
}

export function getOtpExpiryMinutes() {
  return Math.max(1, Number.parseInt(process.env.OTP_EXPIRY_MINUTES || '10', 10) || 10);
}

export function getOtpMaxAttempts() {
  return Math.max(1, Math.min(20, Number.parseInt(process.env.OTP_MAX_ATTEMPTS || '5', 10) || 5));
}

export function getOtpResendCooldownSeconds() {
  return Math.max(10, Number.parseInt(process.env.OTP_RESEND_COOLDOWN_SECONDS || '60', 10) || 60);
}

export function getOtpMaxResends() {
  return Math.max(1, Number.parseInt(process.env.OTP_MAX_RESENDS || '5', 10) || 5);
}

export function resolveTrustedDeviceDays(user = null) {
  const maxAllowed = Math.min(
    90,
    Math.max(1, Number.parseInt(process.env.MAX_TRUSTED_DEVICE_DAYS || '90', 10) || 90)
  );
  const configuredDefault = Math.max(
    1,
    Number.parseInt(process.env.DEFAULT_TRUSTED_DEVICE_DAYS || '30', 10) || 30
  );
  const userDays = Number.parseInt(user?.trustedDeviceDurationDays, 10);
  const chosen = Number.isFinite(userDays) && userDays > 0 ? userDays : configuredDefault;
  return Math.min(maxAllowed, Math.max(1, chosen));
}

export function getTrustedDeviceCookieOptions(expiresAt = null) {
  const isProd = process.env.NODE_ENV === 'production';
  const base = {
    httpOnly: true,
    secure: isProd,
    sameSite: isProd ? 'none' : 'lax',
    path: '/',
  };
  if (expiresAt instanceof Date) {
    return { ...base, expires: expiresAt };
  }
  return { ...base, maxAge: 0 };
}

/**
 * Extracts trusted-device token strictly from HttpOnly cookies (never from req.body or req.query).
 *
 * @param {import('express').Request | null | undefined} req
 * @returns {string | null}
 */
export function extractTrustedDeviceCookie(req) {
  const cookieName = getTrustedDeviceCookieName();
  const raw = req?.cookies?.[cookieName];
  if (!raw || typeof raw !== 'string') {
    return null;
  }
  const clean = raw.trim();
  return clean || null;
}

/**
 * MongoDB-backed sliding-window rate limiter using RateLimitRecord.
 */
async function enforceMongoRateLimit({ key, maxHits, windowMs = RATE_WINDOW_MS, errorMessage }) {
  if (!key) return;
  const now = new Date();
  const cutoff = new Date(now.getTime() - windowMs);
  const expiresAt = new Date(now.getTime() + windowMs);

  const existing = await RateLimitRecord.findOne({ key }).lean();
  const recentHits = (existing?.history || []).filter((ts) => new Date(ts) > cutoff);

  if (recentHits.length >= maxHits) {
    const err = new Error(errorMessage || 'Too many verification requests. Please try again later.');
    err.statusCode = 429;
    err.code = 'OTP_RATE_LIMITED';
    throw err;
  }

  const nextHistory = [...recentHits, now];
  await RateLimitRecord.findOneAndUpdate(
    { key },
    {
      $set: {
        lastSubmission: now,
        history: nextHistory,
        expiresAt,
      },
    },
    { upsert: true, returnDocument: 'after' }
  );
}

/**
 * Persists a sanitized LoginAttempt audit entry. Never stores passwords, raw tokens, or plaintext OTPs.
 */
export async function recordLoginAttempt({
  userId = null,
  attemptedIdentifier = 'unknown',
  authMethod = 'password',
  outcome,
  deviceContext = {},
  anomalyFlags = {},
  timestamp = new Date(),
}) {
  try {
    return await LoginAttempt.create({
      userId,
      attemptedIdentifier: String(attemptedIdentifier || 'unknown').trim().toLowerCase().slice(0, 254),
      authMethod,
      outcome,
      ipAddress: deviceContext.ipAddress || '',
      browser: deviceContext.browser || { name: 'Unknown', version: '' },
      os: deviceContext.os || { name: 'Unknown', version: '' },
      device: deviceContext.device || { type: 'unknown', model: '' },
      location: deviceContext.location || {
        city: 'Unknown',
        state: 'Unknown',
        country: 'Unknown',
        approximateLocation: 'Unavailable',
        latitude: null,
        longitude: null,
      },
      isNewDevice: Boolean(anomalyFlags.isNewDevice),
      isNewBrowser: Boolean(anomalyFlags.isNewBrowser),
      isNewIp: Boolean(anomalyFlags.isNewIp),
      isNewLocation: Boolean(anomalyFlags.isNewLocation),
      timestamp,
    });
  } catch {
    return null;
  }
}

function hasMappableCityState(loc) {
  if (!loc || typeof loc !== 'object') return false;
  if (loc.available === false || loc.approximateLocation === 'Unavailable') return false;
  const city = (loc.city || '').trim();
  const state = (loc.state || '').trim();
  return Boolean((city && city !== 'Unknown') || (state && state !== 'Unknown'));
}

function locationsMatchCityState(locA, locB) {
  const cityA = (locA?.city || 'Unknown').trim().toLowerCase();
  const stateA = (locA?.state || 'Unknown').trim().toLowerCase();
  const cityB = (locB?.city || 'Unknown').trim().toLowerCase();
  const stateB = (locB?.state || 'Unknown').trim().toLowerCase();
  return cityA === cityB && stateA === stateB;
}

/**
 * Finds an active, non-revoked, unexpired TrustedDevice for `userId` matching the raw cookie token.
 */
export async function findValidTrustedDevice(userId, rawTrustToken) {
  if (!userId || !rawTrustToken || typeof rawTrustToken !== 'string') {
    return null;
  }
  const tokenHash = hashSecurityValue(rawTrustToken);
  const now = new Date();
  return TrustedDevice.findOne({
    userId,
    deviceTrustTokenHash: tokenHash,
    revokedAt: null,
    trustedUntil: { $gt: now },
  });
}

/**
 * Creates a new TrustedDevice record storing only the SHA-256 hash of its cookie token.
 */
export async function issueTrustedDevice({ user, deviceContext }) {
  const days = resolveTrustedDeviceDays(user);
  const trustedUntil = new Date(Date.now() + days * 24 * 60 * 60 * 1000);
  const { rawToken, tokenHash } = generateHashedToken(32);

  const trustedDevice = await TrustedDevice.create({
    userId: user._id,
    deviceTrustTokenHash: tokenHash,
    deviceLabel: deviceContext.deviceLabel || 'Unknown Device',
    browser: deviceContext.browser,
    os: deviceContext.os,
    device: deviceContext.device,
    trustedIp: deviceContext.ipAddress || '',
    location: deviceContext.location,
    trustedUntil,
    revokedAt: null,
    lastSeenAt: new Date(),
  });

  return {
    rawTrustToken: rawToken,
    trustedDevice,
    trustedUntil,
    cookieName: getTrustedDeviceCookieName(),
    cookieOptions: getTrustedDeviceCookieOptions(trustedUntil),
  };
}

/**
 * Evaluates login risk against existing TrustedDevice records, browsers, devices, IPs, and cities/states.
 *
 * Policy:
 * - First registration/login with no prior trusted devices or login history bootstraps the initial device.
 * - A valid, unexpired trusted-device cookie tolerates routine IP/ISP changes when browser/device/city match.
 * - A changed city/state triggers OTP even on a valid trusted device.
 * - A missing, invalid, expired, or revoked trusted-device token triggers OTP.
 */
export async function evaluateLoginRisk({ user, req, deviceContext }) {
  const ctx = deviceContext || extractDeviceContext(req);
  const rawTrustCookie = extractTrustedDeviceCookie(req);

  const [hasPriorTrustedDevice, priorSuccessfulLogins, matchedTrustedDevice] = await Promise.all([
    TrustedDevice.exists({ userId: user._id }),
    LoginAttempt.find({
      userId: user._id,
      outcome: { $in: ['success', 'otp_verified'] },
    })
      .sort({ timestamp: -1 })
      .limit(20)
      .lean(),
    findValidTrustedDevice(user._id, rawTrustCookie),
  ]);

  // First-time bootstrap when user has never registered any trusted device or logged in yet
  if (!hasPriorTrustedDevice && priorSuccessfulLogins.length === 0) {
    return {
      requiresOtp: false,
      isFirstBootstrap: true,
      matchedTrustedDevice: null,
      deviceContext: ctx,
      anomalyFlags: {
        isNewDevice: false,
        isNewBrowser: false,
        isNewIp: false,
        isNewLocation: false,
      },
    };
  }

  const isValidTrustedDevice = Boolean(matchedTrustedDevice);
  let isNewDevice = !isValidTrustedDevice;
  let isNewBrowser = false;
  let isNewIp = false;
  let isNewLocation = false;

  const curBrowserName = (ctx.browser?.name || 'Unknown').trim().toLowerCase();
  const curDeviceType = (ctx.device?.type || 'unknown').trim().toLowerCase();
  const curDeviceModel = (ctx.device?.model || '').trim().toLowerCase();
  const curIp = (ctx.ipAddress || '').trim();

  // Browser comparison
  if (matchedTrustedDevice) {
    const trustedBrowser = (matchedTrustedDevice.browser?.name || 'Unknown').trim().toLowerCase();
    if (curBrowserName !== trustedBrowser) {
      isNewBrowser = true;
    }

    const trustedType = (matchedTrustedDevice.device?.type || 'unknown').trim().toLowerCase();
    const trustedModel = (matchedTrustedDevice.device?.model || '').trim().toLowerCase();
    if (curDeviceType !== 'unknown' && trustedType !== 'unknown' && curDeviceType !== trustedType) {
      isNewDevice = true;
    }
    if (curDeviceModel && trustedModel && curDeviceModel !== trustedModel) {
      isNewDevice = true;
    }
  } else {
    const knownBrowsers = new Set(
      priorSuccessfulLogins.map((l) => (l.browser?.name || 'Unknown').trim().toLowerCase())
    );
    if (!knownBrowsers.has(curBrowserName)) {
      isNewBrowser = true;
    }
  }

  // IP comparison (routine IP changes on valid trusted devices do not force OTP alone)
  if (curIp) {
    const knownIps = new Set(
      [
        matchedTrustedDevice?.trustedIp,
        ...priorSuccessfulLogins.map((l) => l.ipAddress),
      ]
        .filter(Boolean)
        .map((ip) => ip.trim())
    );
    if (!knownIps.has(curIp)) {
      isNewIp = true;
    }
  }

  // City / State location comparison (different city/state triggers OTP even on trusted devices)
  if (hasMappableCityState(ctx.location)) {
    const baselineLocation = hasMappableCityState(matchedTrustedDevice?.location)
      ? matchedTrustedDevice.location
      : priorSuccessfulLogins.find((l) => hasMappableCityState(l.location))?.location || null;

    if (baselineLocation && !locationsMatchCityState(ctx.location, baselineLocation)) {
      isNewLocation = true;
    }
  }

  const requiresOtp = !isValidTrustedDevice || isNewDevice || isNewBrowser || isNewLocation;

  return {
    requiresOtp,
    isFirstBootstrap: false,
    matchedTrustedDevice,
    deviceContext: ctx,
    anomalyFlags: {
      isNewDevice,
      isNewBrowser,
      isNewIp,
      isNewLocation,
    },
  };
}

/**
 * Initiates a single-use HMAC-hashed Email OTP challenge for unfamiliar login activity.
 * Never issues JWTs prior to OTP verification.
 */
export async function initiateOtpChallenge({
  user,
  req = null,
  authMethod = 'password',
  rememberMe = true,
  deviceContext = null,
  anomalyFlags = {},
  options = {},
}) {
  const ctx = deviceContext || extractDeviceContext(req, options);

  // Enforce per-user and per-IP creation rate limits
  const maxUserCreate = Number.parseInt(process.env.OTP_USER_RATE_LIMIT_MAX || '10', 10) || 10;
  const maxIpCreate = Number.parseInt(process.env.OTP_IP_RATE_LIMIT_MAX || '20', 10) || 20;
  await enforceMongoRateLimit({
    key: `otp_create_u:${user._id}`,
    maxHits: maxUserCreate,
    errorMessage: 'Too many OTP verification requests for this account. Please try again later.',
  });
  if (ctx.ipAddress) {
    await enforceMongoRateLimit({
      key: `otp_create_ip:${ctx.ipAddress}`,
      maxHits: maxIpCreate,
      errorMessage: 'Too many OTP verification requests from this network. Please try again later.',
    });
  }

  const expiryMinutes = getOtpExpiryMinutes();
  const maxAttempts = getOtpMaxAttempts();
  const cooldownSeconds = getOtpResendCooldownSeconds();
  const now = new Date();
  const expiresAt = new Date(now.getTime() + expiryMinutes * 60 * 1000);

  const otp = generateSixDigitOtp();
  const { rawToken: challengeToken, tokenHash: challengeTokenHash } = generateHashedToken(32);
  const otpHash = hashOtpCode(otp, challengeTokenHash);
  const maskedDestination = maskEmailAddress(user.email);

  await OtpChallenge.create({
    userId: user._id,
    otpHash,
    challengeTokenHash,
    channel: 'email',
    purpose: 'login',
    maskedDestination,
    authMethod,
    rememberMe: Boolean(rememberMe),
    attempts: 0,
    maxAttempts,
    resendCount: 0,
    lastSentAt: now,
    deviceContext: {
      ipAddress: ctx.ipAddress || '',
      browser: ctx.browser,
      os: ctx.os,
      device: ctx.device,
      location: ctx.location,
      deviceLabel: ctx.deviceLabel,
    },
    anomalySignals: {
      isNewDevice: Boolean(anomalyFlags.isNewDevice),
      isNewBrowser: Boolean(anomalyFlags.isNewBrowser),
      isNewIp: Boolean(anomalyFlags.isNewIp),
      isNewLocation: Boolean(anomalyFlags.isNewLocation),
    },
    expiresAt,
    consumedAt: null,
    createdAt: now,
  });

  await deliverEmailOtp({
    toEmail: user.email,
    displayName: user.displayName,
    otp,
    expiresMinutes: expiryMinutes,
    deviceLabel: ctx.deviceLabel,
    locationText: ctx.location?.approximateLocation || 'Unavailable',
    adapter: options.emailAdapter,
  });

  await recordLoginAttempt({
    userId: user._id,
    attemptedIdentifier: user.email,
    authMethod,
    outcome: 'otp_required',
    deviceContext: ctx,
    anomalyFlags,
    timestamp: now,
  });

  return {
    otpRequired: true,
    challengeToken,
    channel: 'email',
    maskedDestination,
    expiresInSeconds: expiryMinutes * 60,
    resendCooldownSeconds: cooldownSeconds,
  };
}

/**
 * Evaluates login security after credentials or Google OAuth have already succeeded.
 * Either creates a session directly (first bootstrap / familiar trusted device) or triggers an Email OTP challenge.
 */
export async function completeOrChallengeLogin({
  user,
  req = null,
  authMethod = 'password',
  rememberMe = true,
  deviceContext = null,
  options = {},
}) {
  const risk = await evaluateLoginRisk({ user, req, deviceContext });

  if (risk.requiresOtp) {
    return initiateOtpChallenge({
      user,
      req,
      authMethod,
      rememberMe,
      deviceContext: risk.deviceContext,
      anomalyFlags: risk.anomalyFlags,
      options,
    });
  }

  // Familiar trusted device or first-time bootstrap -> issue session & record attempt
  const sessionResult = await createUserSession({ user, req });
  let trustedCookie = null;

  if (risk.isFirstBootstrap) {
    trustedCookie = await issueTrustedDevice({ user, deviceContext: risk.deviceContext });
  } else if (risk.matchedTrustedDevice) {
    await TrustedDevice.updateOne(
      { _id: risk.matchedTrustedDevice._id, revokedAt: null },
      {
        $set: {
          lastSeenAt: new Date(),
          ...(risk.deviceContext.ipAddress ? { trustedIp: risk.deviceContext.ipAddress } : {}),
        },
      }
    ).catch(() => {});
  }

  await recordLoginAttempt({
    userId: user._id,
    attemptedIdentifier: user.email,
    authMethod,
    outcome: 'success',
    deviceContext: risk.deviceContext,
    anomalyFlags: risk.anomalyFlags,
  });

  return {
    otpRequired: false,
    accessToken: sessionResult.accessToken,
    refreshToken: sessionResult.refreshToken,
    sid: sessionResult.sid,
    trustedCookie,
  };
}

/**
 * Verifies a 6-digit OTP against a single-use challengeToken.
 * Only upon verification does it consume the challenge, create a UserSession, issue JWTs,
 * and optionally register a TrustedDevice.
 */
export async function verifyOtpChallenge({
  challengeToken,
  otp,
  trustDevice = false,
  req = null,
  options = {},
}) {
  const ctx = extractDeviceContext(req, options);
  const maxVerifyIp = Number.parseInt(process.env.OTP_VERIFY_IP_LIMIT_MAX || '25', 10) || 25;
  if (ctx.ipAddress) {
    await enforceMongoRateLimit({
      key: `otp_verify_ip:${ctx.ipAddress}`,
      maxHits: maxVerifyIp,
      errorMessage: 'Too many OTP verification attempts. Please try again later.',
    });
  }

  if (!challengeToken || typeof challengeToken !== 'string' || !otp || typeof otp !== 'string') {
    const err = new Error('Verification challenge token and 6-digit code are required.');
    err.statusCode = 400;
    throw err;
  }

  const challengeTokenHash = hashSecurityValue(challengeToken.trim());
  const challenge = await OtpChallenge.findOne({
    challengeTokenHash,
    purpose: { $ne: 'delete_account' },
  }).select('+otpHash +challengeTokenHash');

  const now = new Date();
  if (!challenge) {
    await recordLoginAttempt({
      attemptedIdentifier: 'unknown_challenge',
      authMethod: 'otp',
      outcome: 'blocked',
      deviceContext: ctx,
    });
    const err = new Error('Invalid or expired verification challenge.');
    err.statusCode = 401;
    throw err;
  }

  const user = await User.findById(challenge.userId);
  if (!user) {
    const err = new Error('Invalid or expired verification challenge.');
    err.statusCode = 401;
    throw err;
  }

  const maxVerifyUser = Number.parseInt(process.env.OTP_VERIFY_USER_LIMIT_MAX || '15', 10) || 15;
  await enforceMongoRateLimit({
    key: `otp_verify_u:${user._id}`,
    maxHits: maxVerifyUser,
    errorMessage: 'Too many OTP verification attempts for this account. Please request a new challenge.',
  });

  if (challenge.consumedAt) {
    await recordLoginAttempt({
      userId: user._id,
      attemptedIdentifier: user.email,
      authMethod: 'otp',
      outcome: 'blocked',
      deviceContext: ctx,
      anomalyFlags: challenge.anomalySignals,
    });
    const err = new Error('This verification code has already been used.');
    err.statusCode = 401;
    throw err;
  }

  if (!challenge.expiresAt || challenge.expiresAt <= now) {
    await recordLoginAttempt({
      userId: user._id,
      attemptedIdentifier: user.email,
      authMethod: 'otp',
      outcome: 'blocked',
      deviceContext: ctx,
      anomalyFlags: challenge.anomalySignals,
    });
    const err = new Error('Verification code has expired. Please sign in again.');
    err.statusCode = 401;
    throw err;
  }

  if (challenge.attempts >= challenge.maxAttempts) {
    await recordLoginAttempt({
      userId: user._id,
      attemptedIdentifier: user.email,
      authMethod: 'otp',
      outcome: 'blocked',
      deviceContext: ctx,
      anomalyFlags: challenge.anomalySignals,
    });
    const err = new Error('Maximum OTP verification attempts exceeded. Please initiate a new login.');
    err.statusCode = 429;
    throw err;
  }

  const isMatch = verifyOtpCodeConstantTime(otp, challenge.otpHash, challengeTokenHash);
  if (!isMatch) {
    const incremented = await OtpChallenge.findOneAndUpdate(
      { _id: challenge._id, consumedAt: null },
      { $inc: { attempts: 1 } },
      { returnDocument: 'after' }
    );
    const remaining = Math.max(0, (incremented?.maxAttempts || challenge.maxAttempts) - (incremented?.attempts || 0));

    await recordLoginAttempt({
      userId: user._id,
      attemptedIdentifier: user.email,
      authMethod: 'otp',
      outcome: remaining === 0 ? 'blocked' : 'otp_failed',
      deviceContext: ctx,
      anomalyFlags: challenge.anomalySignals,
    });

    const err = new Error(
      remaining > 0
        ? `Invalid verification code. ${remaining} attempt(s) remaining.`
        : 'Maximum OTP verification attempts exceeded. Please initiate a new login.'
    );
    err.statusCode = remaining === 0 ? 429 : 401;
    throw err;
  }

  // Atomically mark challenge consumed so concurrent replay races cannot succeed twice
  const consumed = await OtpChallenge.findOneAndUpdate(
    {
      _id: challenge._id,
      consumedAt: null,
      expiresAt: { $gt: now },
      attempts: { $lt: challenge.maxAttempts },
    },
    {
      $set: { consumedAt: now },
      $inc: { attempts: 1 },
    },
    { returnDocument: 'after' }
  );

  if (!consumed) {
    const err = new Error('Verification challenge is no longer valid.');
    err.statusCode = 401;
    throw err;
  }

  const effectiveCtx = challenge.deviceContext?.browser?.name ? challenge.deviceContext : ctx;
  const sessionResult = await createUserSession({ user, req });

  let trustedCookie = null;
  if (trustDevice === true) {
    trustedCookie = await issueTrustedDevice({ user, deviceContext: effectiveCtx });
  }

  await recordLoginAttempt({
    userId: user._id,
    attemptedIdentifier: user.email,
    authMethod: 'otp',
    outcome: 'otp_verified',
    deviceContext: effectiveCtx,
    anomalyFlags: challenge.anomalySignals,
  });

  return {
    user,
    accessToken: sessionResult.accessToken,
    refreshToken: sessionResult.refreshToken,
    sid: sessionResult.sid,
    rememberMe: challenge.rememberMe !== false,
    trustedCookie,
  };
}

/**
 * Re-issues and emails a fresh 6-digit OTP for an active, unconsumed challenge,
 * enforcing the 60-second resend cooldown and rate limits.
 */
export async function resendOtpChallenge({ challengeToken, req = null, options = {} }) {
  if (!challengeToken || typeof challengeToken !== 'string') {
    const err = new Error('Verification challenge token is required.');
    err.statusCode = 400;
    throw err;
  }

  const ctx = extractDeviceContext(req, options);
  const maxIpCreate = Number.parseInt(process.env.OTP_IP_RATE_LIMIT_MAX || '20', 10) || 20;
  if (ctx.ipAddress) {
    await enforceMongoRateLimit({
      key: `otp_create_ip:${ctx.ipAddress}`,
      maxHits: maxIpCreate,
      errorMessage: 'Too many OTP resend requests from this network. Please try again later.',
    });
  }

  const challengeTokenHash = hashSecurityValue(challengeToken.trim());
  const challenge = await OtpChallenge.findOne({
    challengeTokenHash,
    purpose: { $ne: 'delete_account' },
  }).select('+challengeTokenHash');
  const now = new Date();

  if (!challenge || challenge.consumedAt || !challenge.expiresAt || challenge.expiresAt <= now) {
    const err = new Error('Verification challenge is invalid or has expired.');
    err.statusCode = 401;
    throw err;
  }

  const cooldownSeconds = getOtpResendCooldownSeconds();
  const lastSentMs = challenge.lastSentAt ? new Date(challenge.lastSentAt).getTime() : 0;
  const elapsedMs = now.getTime() - lastSentMs;
  if (elapsedMs < cooldownSeconds * 1000) {
    const retryAfterSeconds = Math.ceil((cooldownSeconds * 1000 - elapsedMs) / 1000);
    const err = new Error(`Please wait ${retryAfterSeconds}s before requesting another code.`);
    err.statusCode = 429;
    err.code = 'OTP_RESEND_COOLDOWN';
    err.retryAfterSeconds = retryAfterSeconds;
    throw err;
  }

  const maxResends = getOtpMaxResends();
  if ((challenge.resendCount || 0) >= maxResends) {
    const err = new Error('Maximum OTP resend limit reached. Please start a new login.');
    err.statusCode = 429;
    err.code = 'OTP_MAX_RESENDS';
    throw err;
  }

  const user = await User.findById(challenge.userId);
  if (!user) {
    const err = new Error('User not found.');
    err.statusCode = 404;
    throw err;
  }

  const maxUserCreate = Number.parseInt(process.env.OTP_USER_RATE_LIMIT_MAX || '10', 10) || 10;
  await enforceMongoRateLimit({
    key: `otp_create_u:${user._id}`,
    maxHits: maxUserCreate,
    errorMessage: 'Too many OTP requests for this account. Please try again later.',
  });

  const expiryMinutes = getOtpExpiryMinutes();
  const newOtp = generateSixDigitOtp();
  const newOtpHash = hashOtpCode(newOtp, challengeTokenHash);
  const newExpiresAt = new Date(now.getTime() + expiryMinutes * 60 * 1000);

  await OtpChallenge.updateOne(
    { _id: challenge._id, consumedAt: null },
    {
      $set: {
        otpHash: newOtpHash,
        attempts: 0,
        lastSentAt: now,
        expiresAt: newExpiresAt,
      },
      $inc: { resendCount: 1 },
    }
  );

  await deliverEmailOtp({
    toEmail: user.email,
    displayName: user.displayName,
    otp: newOtp,
    expiresMinutes: expiryMinutes,
    deviceLabel: challenge.deviceContext?.deviceLabel || ctx.deviceLabel,
    locationText: challenge.deviceContext?.location?.approximateLocation || 'Unavailable',
    adapter: options.emailAdapter,
  });

  return {
    resent: true,
    channel: 'email',
    maskedDestination: challenge.maskedDestination,
    expiresInSeconds: expiryMinutes * 60,
    resendCooldownSeconds: cooldownSeconds,
  };
}

/**
 * Initiates a single-use Email OTP challenge scoped exclusively to permanent account deletion
 * (for example, Google-only accounts that have no user-chosen local password).
 */
export async function initiateAccountDeletionOtp({ user, req = null, options = {} }) {
  if (!user?._id || !user?.email) {
    const err = new Error('Authenticated user email is required for account deletion verification.');
    err.statusCode = 400;
    throw err;
  }

  const ctx = extractDeviceContext(req, options);
  const maxUserCreate = Number.parseInt(process.env.OTP_USER_RATE_LIMIT_MAX || '10', 10) || 10;
  const maxIpCreate = Number.parseInt(process.env.OTP_IP_RATE_LIMIT_MAX || '20', 10) || 20;

  await enforceMongoRateLimit({
    key: `otp_delete_u:${user._id}`,
    maxHits: maxUserCreate,
    errorMessage: 'Too many account deletion verification requests. Please try again later.',
  });
  if (ctx.ipAddress) {
    await enforceMongoRateLimit({
      key: `otp_delete_ip:${ctx.ipAddress}`,
      maxHits: maxIpCreate,
      errorMessage: 'Too many verification requests from this network. Please try again later.',
    });
  }

  const expiryMinutes = getOtpExpiryMinutes();
  const maxAttempts = getOtpMaxAttempts();
  const now = new Date();
  const expiresAt = new Date(now.getTime() + expiryMinutes * 60 * 1000);

  const otp = generateSixDigitOtp();
  const { rawToken: challengeToken, tokenHash: challengeTokenHash } = generateHashedToken(32);
  const otpHash = hashOtpCode(otp, challengeTokenHash);
  const maskedDestination = maskEmailAddress(user.email);

  await OtpChallenge.create({
    userId: user._id,
    otpHash,
    challengeTokenHash,
    channel: 'email',
    purpose: 'delete_account',
    maskedDestination,
    authMethod: user.googleId ? 'google' : 'password',
    rememberMe: false,
    attempts: 0,
    maxAttempts,
    resendCount: 0,
    lastSentAt: now,
    deviceContext: {
      ipAddress: ctx.ipAddress || '',
      browser: ctx.browser,
      os: ctx.os,
      device: ctx.device,
      location: ctx.location,
      deviceLabel: ctx.deviceLabel,
    },
    expiresAt,
    consumedAt: null,
    createdAt: now,
  });

  await deliverEmailOtp({
    toEmail: user.email,
    displayName: user.displayName,
    otp,
    expiresMinutes: expiryMinutes,
    deviceLabel: ctx.deviceLabel,
    locationText: ctx.location?.approximateLocation || 'Unavailable',
    adapter: options.emailAdapter,
  });

  return {
    challengeToken,
    channel: 'email',
    maskedDestination,
    expiresInSeconds: expiryMinutes * 60,
  };
}

/**
 * Verifies a 6-digit account-deletion OTP challenge strictly bound to `user._id`.
 */
export async function verifyAccountDeletionOtp({
  user,
  challengeToken,
  otp,
  req = null,
  options = {},
}) {
  const ctx = extractDeviceContext(req, options);
  const maxVerifyIp = Number.parseInt(process.env.OTP_VERIFY_IP_LIMIT_MAX || '25', 10) || 25;
  if (ctx.ipAddress) {
    await enforceMongoRateLimit({
      key: `otp_delete_verify_ip:${ctx.ipAddress}`,
      maxHits: maxVerifyIp,
      errorMessage: 'Too many verification attempts. Please try again later.',
    });
  }

  if (!user?._id || !challengeToken || typeof challengeToken !== 'string' || !otp || typeof otp !== 'string') {
    const err = new Error('Verification challenge token and 6-digit code are required.');
    err.statusCode = 400;
    throw err;
  }

  const challengeTokenHash = hashSecurityValue(challengeToken.trim());
  const challenge = await OtpChallenge.findOne({
    challengeTokenHash,
    userId: user._id,
    purpose: 'delete_account',
  }).select('+otpHash +challengeTokenHash');

  const now = new Date();
  if (!challenge || challenge.consumedAt || !challenge.expiresAt || challenge.expiresAt <= now) {
    const err = new Error('Invalid or expired deletion verification code. Please request a new code.');
    err.statusCode = 401;
    throw err;
  }

  if (challenge.attempts >= challenge.maxAttempts) {
    const err = new Error('Maximum verification attempts exceeded. Please request a new code.');
    err.statusCode = 429;
    throw err;
  }

  const isMatch = verifyOtpCodeConstantTime(otp, challenge.otpHash, challengeTokenHash);
  if (!isMatch) {
    const incremented = await OtpChallenge.findOneAndUpdate(
      { _id: challenge._id, consumedAt: null },
      { $inc: { attempts: 1 } },
      { returnDocument: 'after' }
    );
    const remaining = Math.max(0, (incremented?.maxAttempts || challenge.maxAttempts) - (incremented?.attempts || 0));
    const err = new Error(
      remaining > 0
        ? `Invalid verification code. ${remaining} attempt(s) remaining.`
        : 'Maximum verification attempts exceeded. Please request a new code.'
    );
    err.statusCode = remaining === 0 ? 429 : 401;
    throw err;
  }

  const consumed = await OtpChallenge.findOneAndUpdate(
    {
      _id: challenge._id,
      userId: user._id,
      purpose: 'delete_account',
      consumedAt: null,
      expiresAt: { $gt: now },
      attempts: { $lt: challenge.maxAttempts },
    },
    { $set: { consumedAt: now }, $inc: { attempts: 1 } },
    { returnDocument: 'after' }
  );

  if (!consumed) {
    const err = new Error('Deletion verification challenge is no longer valid.');
    err.statusCode = 401;
    throw err;
  }

  return true;
}
