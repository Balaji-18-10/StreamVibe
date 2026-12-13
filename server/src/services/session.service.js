import crypto from 'crypto';
import User from '../models/User.model.js';
import UserSession from '../models/UserSession.model.js';
import {
  generateTokenPair,
  verifyAccessToken,
  verifyRefreshToken,
  getTokenExpiresAt,
} from '../utils/jwt.js';
import { hashSecurityValue } from '../utils/loginSecurityHelpers.js';
import { extractDeviceContext } from './deviceContext.service.js';

const SESSION_TOUCH_INTERVAL_MS = 60 * 1000;

let socketRevocationHooks = null;

/**
 * Registers Socket.IO disconnect callbacks so session revocation immediately drops live sockets
 * without introducing circular imports between socket.js and session.service.js.
 *
 * @param {{ disconnectSession?: (sid: string) => void, disconnectUser?: (userId: string, opts?: object) => void } | null} hooks
 */
export function registerSocketRevocationNotifier(hooks) {
  socketRevocationHooks = hooks || null;
}

/**
 * Verifies an access JWT, loads the owning user, and validates UserSession status when `sid` is present.
 * Rejects revoked sessions, expired sessions (`expiresAt <= now`), missing sessions, cross-user mismatches,
 * and download-scoped `dl_sec_` tokens. Preserves bounded compatibility for sid-less legacy/helper tokens
 * unless invalidated by `User.sessionsRevokedAt`.
 *
 * @param {string} token
 * @returns {Promise<{ user: object, session: object | null, decoded: object } | { errorStatus: number, errorMessage: string }>}
 */
export async function validateAccessJwtAndSession(token) {
  if (!token || typeof token !== 'string' || token.startsWith('dl_sec_')) {
    return { errorStatus: 401, errorMessage: 'Invalid authentication token.' };
  }

  const decoded = verifyAccessToken(token);
  if (!decoded?._id) {
    return { errorStatus: 401, errorMessage: 'Invalid authentication token.' };
  }

  const user = await User.findById(decoded._id).select('-password -refreshToken');
  if (!user) {
    return { errorStatus: 401, errorMessage: 'User no longer exists.' };
  }

  const now = new Date();

  if (decoded.sid) {
    const session = await UserSession.findOne({
      sid: decoded.sid,
      userId: user._id,
    });

    if (
      !session ||
      String(session.userId) !== String(user._id) ||
      session.isRevoked ||
      !session.expiresAt ||
      session.expiresAt.getTime() <= now.getTime()
    ) {
      return { errorStatus: 401, errorMessage: 'Session is invalid, expired, or has been revoked.' };
    }

    if (
      !session.lastActivityAt ||
      now.getTime() - session.lastActivityAt.getTime() > SESSION_TOUCH_INTERVAL_MS
    ) {
      UserSession.updateOne(
        { _id: session._id, isRevoked: false },
        { $set: { lastActivityAt: now } }
      ).catch(() => {});
    }

    return { user, session, decoded };
  }

  // Legacy / test-helper sid-less access token bounded compatibility
  if (
    user.sessionsRevokedAt &&
    typeof decoded.iat === 'number' &&
    decoded.iat * 1000 < user.sessionsRevokedAt.getTime()
  ) {
    return { errorStatus: 401, errorMessage: 'Session has been revoked. Please log in again.' };
  }

  return { user, session: null, decoded };
}

/**
 * Checks whether an already-established socket's session remains active (not revoked or expired).
 *
 * @param {string | import('mongoose').Types.ObjectId} userId
 * @param {string | null} sid
 * @param {number | null} [tokenIat=null]
 * @returns {Promise<boolean>}
 */
export async function isSessionStillActive(userId, sid, tokenIat = null) {
  if (!userId) return false;
  const now = new Date();

  if (sid) {
    const session = await UserSession.findOne({ sid, userId })
      .select('userId isRevoked expiresAt')
      .lean();
    return Boolean(
      session &&
        String(session.userId) === String(userId) &&
        !session.isRevoked &&
        session.expiresAt &&
        new Date(session.expiresAt).getTime() > now.getTime()
    );
  }

  const user = await User.findById(userId).select('sessionsRevokedAt').lean();
  if (!user) return false;
  if (
    user.sessionsRevokedAt &&
    typeof tokenIat === 'number' &&
    tokenIat * 1000 < new Date(user.sessionsRevokedAt).getTime()
  ) {
    return false;
  }
  return true;
}

/**
 * Compares two hex digest strings in constant time to prevent timing side-channels.
 *
 * @param {string} a
 * @param {string} b
 * @returns {boolean}
 */
function timingSafeEqualHex(a, b) {
  if (!a || !b || typeof a !== 'string' || typeof b !== 'string') {
    return false;
  }
  if (a.length !== b.length) {
    return false;
  }
  return crypto.timingSafeEqual(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
}

/**
 * Creates a new UserSession document and issues an access + refresh JWT pair bound to `sid`.
 * Never stores the raw refresh token in MongoDB (SHA-256 hash only).
 *
 * @param {{ user: object, req?: import('express').Request | null, themeAtLogin?: 'light' | 'dark' }} params
 * @returns {Promise<{ accessToken: string, refreshToken: string, sid: string, session: object }>}
 */
export async function createUserSession({ user, req = null, themeAtLogin }) {
  const sid = crypto.randomUUID();
  const { accessToken, refreshToken } = generateTokenPair(user, { sid });
  const refreshTokenHash = hashSecurityValue(refreshToken);
  const expiresAt = getTokenExpiresAt(refreshToken);
  const deviceContext = extractDeviceContext(req);

  const effectiveTheme =
    themeAtLogin === 'light' || themeAtLogin === 'dark'
      ? themeAtLogin
      : user.activeTheme === 'light'
        ? 'light'
        : 'dark';

  const session = await UserSession.create({
    userId: user._id,
    sid,
    refreshTokenHash,
    browser: deviceContext.browser,
    os: deviceContext.os,
    device: deviceContext.device,
    ipAddress: deviceContext.ipAddress,
    location: deviceContext.location,
    themeAtLogin: effectiveTheme,
    isRevoked: false,
    revokedAt: null,
    lastActivityAt: new Date(),
    expiresAt,
  });

  // Clear any legacy plaintext refresh token if still present on User
  if (user.refreshToken) {
    await User.updateOne({ _id: user._id }, { $set: { refreshToken: '' } }).catch(() => {});
  }

  return {
    accessToken,
    refreshToken,
    sid,
    session,
  };
}

/**
 * Validates and rotates a refresh token for an active UserSession (or upgrades a valid legacy
 * User.refreshToken session into a multi-session UserSession record).
 * Rejects revoked, expired, or replayed refresh tokens.
 *
 * @param {string} rawRefreshToken
 * @param {import('express').Request | null} [req=null]
 * @returns {Promise<{ accessToken: string, refreshToken: string, user: object, sid: string }>}
 */
export async function rotateSessionRefreshToken(rawRefreshToken, req = null) {
  if (!rawRefreshToken || typeof rawRefreshToken !== 'string') {
    const err = new Error('No refresh token provided.');
    err.statusCode = 401;
    throw err;
  }

  const decoded = verifyRefreshToken(rawRefreshToken);
  const userId = decoded?._id;
  if (!userId) {
    const err = new Error('Invalid refresh token.');
    err.statusCode = 401;
    throw err;
  }

  // Case A: Multi-session token with explicit `sid`
  if (decoded.sid) {
    const session = await UserSession.findOne({
      sid: decoded.sid,
      userId,
    }).select('+refreshTokenHash');

    const now = new Date();
    if (!session || session.isRevoked || !session.expiresAt || session.expiresAt <= now) {
      const err = new Error('Session is invalid, expired, or has been revoked.');
      err.statusCode = 401;
      throw err;
    }

    const presentedHash = hashSecurityValue(rawRefreshToken);
    if (!timingSafeEqualHex(presentedHash, session.refreshTokenHash)) {
      // Refresh token replay detected on active session — revoke this session immediately
      await UserSession.updateOne(
        { _id: session._id, isRevoked: false },
        { $set: { isRevoked: true, revokedAt: now } }
      );
      if (socketRevocationHooks?.disconnectSession) {
        Promise.resolve(socketRevocationHooks.disconnectSession(session.sid)).catch(() => {});
      }
      const err = new Error('Invalid refresh token.');
      err.statusCode = 401;
      throw err;
    }

    const user = await User.findById(userId);
    if (!user) {
      const err = new Error('User no longer exists.');
      err.statusCode = 401;
      throw err;
    }

    const { accessToken, refreshToken: nextRefreshToken } = generateTokenPair(user, {
      sid: session.sid,
    });
    const nextHash = hashSecurityValue(nextRefreshToken);
    const nextExpiresAt = getTokenExpiresAt(nextRefreshToken);

    const updated = await UserSession.findOneAndUpdate(
      {
        _id: session._id,
        userId,
        sid: session.sid,
        refreshTokenHash: presentedHash,
        isRevoked: false,
        expiresAt: { $gt: now },
      },
      {
        $set: {
          refreshTokenHash: nextHash,
          lastActivityAt: now,
          expiresAt: nextExpiresAt,
        },
      },
      { returnDocument: 'after' }
    );

    if (!updated) {
      const err = new Error('Invalid refresh token.');
      err.statusCode = 401;
      throw err;
    }

    return {
      accessToken,
      refreshToken: nextRefreshToken,
      user,
      sid: session.sid,
    };
  }

  // Case B: Backward compatibility for legacy pre-Phase-B refresh tokens without `sid`
  const user = await User.findById(userId).select('+refreshToken');
  if (!user || !user.refreshToken) {
    const err = new Error('Invalid refresh token.');
    err.statusCode = 401;
    throw err;
  }

  const presentedHash = hashSecurityValue(rawRefreshToken);
  const matchesLegacyPlaintext = timingSafeEqualHex(
    hashSecurityValue(user.refreshToken),
    presentedHash
  );
  const matchesLegacyHashed = timingSafeEqualHex(user.refreshToken, presentedHash);

  if (!matchesLegacyPlaintext && !matchesLegacyHashed) {
    const err = new Error('Invalid refresh token.');
    err.statusCode = 401;
    throw err;
  }

  // Atomically consume legacy refresh token before creating a new UserSession to block replay races
  const legacyCleared = await User.findOneAndUpdate(
    { _id: user._id, refreshToken: user.refreshToken },
    { $set: { refreshToken: '' } },
    { returnDocument: 'after' }
  );
  if (!legacyCleared) {
    const err = new Error('Invalid refresh token.');
    err.statusCode = 401;
    throw err;
  }

  const created = await createUserSession({ user, req });
  return {
    accessToken: created.accessToken,
    refreshToken: created.refreshToken,
    user,
    sid: created.sid,
  };
}

/**
 * Revokes a single session by `sid` for the owning user.
 *
 * @param {string | import('mongoose').Types.ObjectId} userId
 * @param {string} sid
 * @returns {Promise<object | null>}
 */
export async function revokeSessionBySid(userId, sid) {
  if (!userId || !sid) return null;
  const now = new Date();
  const revoked = await UserSession.findOneAndUpdate(
    { userId, sid, isRevoked: false },
    { $set: { isRevoked: true, revokedAt: now } },
    { returnDocument: 'after' }
  );
  if (revoked && socketRevocationHooks?.disconnectSession) {
    Promise.resolve(socketRevocationHooks.disconnectSession(sid)).catch(() => {});
  }
  return revoked;
}

/**
 * Fallback helper to revoke a session matched by raw refresh token hash.
 *
 * @param {string | import('mongoose').Types.ObjectId} userId
 * @param {string} rawRefreshToken
 */
export async function revokeSessionByRefreshToken(userId, rawRefreshToken) {
  if (!userId || !rawRefreshToken) return null;
  const tokenHash = hashSecurityValue(rawRefreshToken);
  const now = new Date();
  const revoked = await UserSession.findOneAndUpdate(
    { userId, refreshTokenHash: tokenHash, isRevoked: false },
    { $set: { isRevoked: true, revokedAt: now } },
    { returnDocument: 'after' }
  );

  if (revoked?.sid && socketRevocationHooks?.disconnectSession) {
    Promise.resolve(socketRevocationHooks.disconnectSession(revoked.sid)).catch(() => {});
  }

  // Also clear legacy field if it matched an unmigrated refresh token
  await User.updateOne(
    { _id: userId, refreshToken: rawRefreshToken },
    { $set: { refreshToken: '' } }
  ).catch(() => {});

  return revoked;
}

/**
 * Revokes all active sessions for a user (optionally keeping one current `exceptSid`).
 * Also clears legacy `User.refreshToken` and stamps `sessionsRevokedAt` when revoking everything.
 *
 * @param {string | import('mongoose').Types.ObjectId} userId
 * @param {{ exceptSid?: string | null }} [options={}]
 * @returns {Promise<{ revokedCount: number }>}
 */
export async function revokeAllUserSessions(userId, options = {}) {
  const now = new Date();
  const filter = { userId, isRevoked: false };
  if (options.exceptSid) {
    filter.sid = { $ne: options.exceptSid };
  }

  const updateRes = await UserSession.updateMany(filter, {
    $set: { isRevoked: true, revokedAt: now },
  });

  if (!options.exceptSid) {
    await User.updateOne(
      { _id: userId },
      { $set: { refreshToken: '', sessionsRevokedAt: now } }
    );
  }

  if (socketRevocationHooks?.disconnectUser) {
    Promise.resolve(
      socketRevocationHooks.disconnectUser(String(userId), { exceptSid: options.exceptSid || null })
    ).catch(() => {});
  }

  return { revokedCount: updateRes?.modifiedCount || 0 };
}

/**
 * Lists non-expired, unrevoked sessions for an authenticated user without leaking token hashes.
 *
 * @param {string | import('mongoose').Types.ObjectId} userId
 * @param {string | null} [currentSid=null]
 */
export async function listActiveUserSessions(userId, currentSid = null) {
  const now = new Date();
  const sessions = await UserSession.find({
    userId,
    isRevoked: false,
    expiresAt: { $gt: now },
  })
    .sort({ lastActivityAt: -1 })
    .lean();

  return sessions.map((s) => ({
    sid: s.sid,
    isCurrent: Boolean(currentSid && s.sid === currentSid),
    browser: s.browser,
    os: s.os,
    device: s.device,
    ipAddress: s.ipAddress,
    location: s.location,
    themeAtLogin: s.themeAtLogin,
    lastActivityAt: s.lastActivityAt,
    expiresAt: s.expiresAt,
    createdAt: s.createdAt,
  }));
}
