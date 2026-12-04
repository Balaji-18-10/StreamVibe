import { verifyAccessToken } from '../utils/jwt.js';
import User from '../models/User.model.js';
import VideoDownload from '../models/VideoDownload.model.js';
import { asyncHandler } from '../utils/apiHelpers.js';

/**
 * Protect routes — verifies JWT from Authorization header or cookie.
 * Supports DownloadToken Authorization scheme for scoped download streaming.
 * Attaches req.user with full user document (minus password).
 */
export const protect = asyncHandler(async (req, res, next) => {
  let token;

  // 1. Try Authorization header
  if (req.headers.authorization?.startsWith('Bearer ')) {
    token = req.headers.authorization.split(' ')[1];
  }
  // 2. Fallback to httpOnly cookie
  else if (req.cookies?.accessToken) {
    token = req.cookies.accessToken;
  }
  // 3. Download authorization token scheme: Authorization: DownloadToken <token>
  else if (req.headers.authorization?.startsWith('DownloadToken ')) {
    const sessionToken = req.headers.authorization.slice(14).trim();
    const download = await VideoDownload.findOne({ sessionToken });
    if (download && download.sessionExpiresAt && new Date(download.sessionExpiresAt).getTime() >= Date.now()) {
      const user = await User.findById(download.user).select('-password -refreshToken');
      if (user) {
        req.user = user;
        req.downloadSessionToken = sessionToken;
        return next();
      }
    }
    return res.status(401).json({ success: false, message: 'Invalid or expired download authorization token' });
  }
  // 4. Download session token header: X-Download-Token or X-Session-Token
  else if (req.headers['x-download-token'] || req.headers['x-session-token']) {
    const sessionToken = req.headers['x-download-token'] || req.headers['x-session-token'];
    const download = await VideoDownload.findOne({ sessionToken });
    if (download && download.sessionExpiresAt && new Date(download.sessionExpiresAt).getTime() >= Date.now()) {
      const user = await User.findById(download.user).select('-password -refreshToken');
      if (user) {
        req.user = user;
        req.downloadSessionToken = sessionToken;
        return next();
      }
    }
    return res.status(401).json({ success: false, message: 'Invalid or expired download authorization token' });
  }

  // Reject download tokens in URL query strings — tokens MUST NOT be transported via URLs
  if (req.query?.token) {
    return res.status(401).json({
      success: false,
      message: 'Download tokens in URL query strings are rejected for security. Use X-Download-Token or Authorization headers.',
    });
  }

  if (!token) {
    return res.status(401).json({ success: false, message: 'Access denied. No token provided.' });
  }

  const decoded = verifyAccessToken(token);
  const user = await User.findById(decoded._id).select('-password -refreshToken');

  if (!user) {
    return res.status(401).json({ success: false, message: 'User no longer exists.' });
  }

  req.user = user;
  next();
});

/**
 * Optional auth — attaches req.user if token present, but doesn't block.
 * Use for routes where auth changes response (e.g., like status).
 */
export const optionalAuth = asyncHandler(async (req, res, next) => {
  let token;
  if (req.headers.authorization?.startsWith('Bearer ')) {
    token = req.headers.authorization.split(' ')[1];
  } else if (req.cookies?.accessToken) {
    token = req.cookies.accessToken;
  }

  if (!token) return next();

  try {
    const decoded = verifyAccessToken(token);
    const user = await User.findById(decoded._id).select('-password -refreshToken');
    req.user = user || null;
  } catch {
    req.user = null;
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
