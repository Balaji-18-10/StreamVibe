import crypto from 'crypto';
import jwt from 'jsonwebtoken';

/**
 * Generate a short-lived access token (default 15m).
 * Includes a unique `jti` and optional `sid` for per-session tracking.
 */
export const generateAccessToken = (payload, options = {}) => {
  const sid = options.sid || payload?.sid;
  return jwt.sign(
    {
      ...payload,
      ...(sid ? { sid } : {}),
      tokenType: 'access',
      jti: crypto.randomUUID(),
    },
    process.env.JWT_ACCESS_SECRET,
    {
      expiresIn: options.expiresIn || process.env.JWT_ACCESS_EXPIRES_IN || '15m',
    }
  );
};

/**
 * Generate a long-lived refresh token (default 7d).
 * Includes a unique `jti` so rapid rotations within the same second remain distinct.
 */
export const generateRefreshToken = (payload, options = {}) => {
  const sid = options.sid || payload?.sid;
  return jwt.sign(
    {
      ...payload,
      ...(sid ? { sid } : {}),
      tokenType: 'refresh',
      jti: crypto.randomUUID(),
    },
    process.env.JWT_REFRESH_SECRET,
    {
      expiresIn: options.expiresIn || process.env.JWT_REFRESH_EXPIRES_IN || '7d',
    }
  );
};

/**
 * Verify an access token. Throws on invalid/expired.
 */
export const verifyAccessToken = (token) => {
  const decoded = jwt.verify(token, process.env.JWT_ACCESS_SECRET);
  if (decoded?.tokenType && decoded.tokenType !== 'access') {
    const err = new Error('Invalid token type for access authentication.');
    err.name = 'JsonWebTokenError';
    throw err;
  }
  return decoded;
};

/**
 * Verify a refresh token. Throws on invalid/expired.
 */
export const verifyRefreshToken = (token) => {
  const decoded = jwt.verify(token, process.env.JWT_REFRESH_SECRET);
  if (decoded?.tokenType && decoded.tokenType !== 'refresh') {
    const err = new Error('Invalid token type for refresh rotation.');
    err.name = 'JsonWebTokenError';
    throw err;
  }
  return decoded;
};

/**
 * Extracts the exact Date when a signed JWT expires based on its `exp` claim.
 *
 * @param {string} token
 * @param {number} [fallbackMs=7 * 24 * 60 * 60 * 1000]
 * @returns {Date}
 */
export const getTokenExpiresAt = (token, fallbackMs = 7 * 24 * 60 * 60 * 1000) => {
  const decoded = jwt.decode(token);
  if (decoded && typeof decoded.exp === 'number') {
    return new Date(decoded.exp * 1000);
  }
  return new Date(Date.now() + fallbackMs);
};

/**
 * Generate both tokens and return them with the session identifier (`sid`).
 */
export const generateTokenPair = (user, options = {}) => {
  const sid = options.sid || null;
  const payload = {
    _id: user._id,
    username: user.username,
    email: user.email,
    role: user.role,
    avatar: user.avatar,
    ...(sid ? { sid } : {}),
  };
  return {
    accessToken: generateAccessToken(payload),
    refreshToken: generateRefreshToken({ _id: user._id, ...(sid ? { sid } : {}) }),
    ...(sid ? { sid } : {}),
  };
};
