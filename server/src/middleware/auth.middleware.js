import User from '../models/User.model.js';
import VideoDownload from '../models/VideoDownload.model.js';
import { validateAccessJwtAndSession } from '../services/session.service.js';
import { asyncHandler } from '../utils/apiHelpers.js';

/**
 * Extracts a bearer or cookie JWT for user authentication.
 * Explicitly rejects download-scoped `dl_sec_` tokens and `DownloadToken` schemes.
 *
 * @param {import('express').Request} req
 * @returns {{ token: string | null, rejectedDownloadScheme: boolean }}
 */
function extractAuthJwt(req) {
  const authHeader = req.headers.authorization;
  if (typeof authHeader === 'string' && authHeader.trim()) {
    const trimmed = authHeader.trim();
    if (trimmed.startsWith('DownloadToken ')) {
      return { token: null, rejectedDownloadScheme: true };
    }
    if (trimmed.startsWith('Bearer ')) {
      const candidate = trimmed.slice(7).trim();
      if (candidate.startsWith('dl_sec_')) {
        return { token: null, rejectedDownloadScheme: true };
      }
      return { token: candidate || null, rejectedDownloadScheme: false };
    }
  }

  if (req.cookies?.accessToken) {
    const cookieToken = String(req.cookies.accessToken).trim();
    if (cookieToken.startsWith('dl_sec_')) {
      return { token: null, rejectedDownloadScheme: true };
    }
    return { token: cookieToken || null, rejectedDownloadScheme: false };
  }

  return { token: null, rejectedDownloadScheme: false };
}

/**
 * Protect routes — verifies user authentication JWT (Bearer or accessToken cookie) and UserSession state.
 * Never permits download tokens (`DownloadToken`, `X-Download-Token`, `X-Session-Token`, `?token=`)
 * to authenticate user endpoints.
 */
export const protect = asyncHandler(async (req, res, next) => {
  if (req.query?.token) {
    return res.status(401).json({
      success: false,
      message: 'Authentication tokens in URL query strings are rejected for security.',
    });
  }

  const { token, rejectedDownloadScheme } = extractAuthJwt(req);

  if (rejectedDownloadScheme) {
    return res.status(401).json({
      success: false,
      message: 'Download tokens cannot be used for user authentication.',
    });
  }

  if (!token) {
    return res.status(401).json({ success: false, message: 'Access denied. No token provided.' });
  }

  const authResult = await validateAccessJwtAndSession(token);
  if (authResult.errorStatus) {
    return res.status(authResult.errorStatus).json({
      success: false,
      message: authResult.errorMessage,
    });
  }

  req.user = authResult.user;
  req.sessionId = authResult.session?.sid || null;
  req.userSession = authResult.session || null;
  next();
});

/**
 * Scoped authentication strictly for download streaming/completion routes (`/:downloadId/file`, `/:downloadId/complete`).
 * Accepts valid user JWTs OR valid download-scoped session tokens bound to the target download record.
 */
export const protectDownloadAccess = asyncHandler(async (req, res, next) => {
  if (req.query?.token) {
    return res.status(401).json({
      success: false,
      message: 'Download tokens in URL query strings are rejected for security. Use X-Download-Token or Authorization headers.',
    });
  }

  const { token } = extractAuthJwt(req);
  if (token) {
    const authResult = await validateAccessJwtAndSession(token);
    if (authResult.errorStatus) {
      return res.status(authResult.errorStatus).json({
        success: false,
        message: authResult.errorMessage,
      });
    }
    req.user = authResult.user;
    req.sessionId = authResult.session?.sid || null;
    req.userSession = authResult.session || null;
    return next();
  }

  // Fallback exclusively on download streaming/completion endpoints: scoped download session token
  let sessionToken = req.headers['x-download-token'] || req.headers['x-session-token'] || null;
  if (!sessionToken && typeof req.headers.authorization === 'string') {
    const trimmed = req.headers.authorization.trim();
    if (trimmed.startsWith('DownloadToken ')) {
      sessionToken = trimmed.slice(14).trim();
    } else if (trimmed.startsWith('Bearer dl_sec_')) {
      sessionToken = trimmed.slice(7).trim();
    }
  }

  if (sessionToken) {
    const download = await VideoDownload.findOne({ sessionToken });
    const matchesTarget =
      !req.params?.downloadId || (download && String(download._id) === String(req.params.downloadId));

    if (
      download &&
      matchesTarget &&
      download.sessionExpiresAt &&
      new Date(download.sessionExpiresAt).getTime() >= Date.now()
    ) {
      const user = await User.findById(download.user).select('-password -refreshToken');
      if (user) {
        req.user = user;
        req.downloadSessionToken = sessionToken;
        return next();
      }
    }

    return res.status(401).json({
      success: false,
      message: 'Invalid or expired download authorization token',
    });
  }

  return res.status(401).json({ success: false, message: 'Access denied. No token provided.' });
});

/**
 * Optional auth — attaches req.user if valid access JWT present, otherwise continues unauthenticated.
 */
export const optionalAuth = asyncHandler(async (req, res, next) => {
  const { token } = extractAuthJwt(req);
  if (!token) return next();

  try {
    const authResult = await validateAccessJwtAndSession(token);
    if (!authResult.errorStatus) {
      req.user = authResult.user;
      req.sessionId = authResult.session?.sid || null;
      req.userSession = authResult.session || null;
    } else {
      req.user = null;
      req.sessionId = null;
    }
  } catch {
    req.user = null;
    req.sessionId = null;
  }
  next();
});

/**
 * Role-based access control. Must be used after protect().
 * @param {...string} roles - Allowed roles
 */
export const authorize = (...roles) => (req, res, next) => {
  if (!roles.includes(req.user?.role)) {
    return res.status(403).json({ success: false, message: 'You do not have permission to perform this action.' });
  }
  next();
};
