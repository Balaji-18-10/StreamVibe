import User from '../models/User.model.js';
import Playlist from '../models/Playlist.model.js';
import TrustedDevice from '../models/TrustedDevice.model.js';
import LoginAttempt from '../models/LoginAttempt.model.js';
import { asyncHandler, sendSuccess, getPagination, buildPaginationMeta } from '../utils/apiHelpers.js';
import {
  createUserSession,
  rotateSessionRefreshToken,
  revokeSessionBySid,
  revokeSessionByRefreshToken,
  revokeAllUserSessions,
  listActiveUserSessions,
} from '../services/session.service.js';
import {
  completeOrChallengeLogin,
  verifyOtpChallenge,
  resendOtpChallenge,
  issueTrustedDevice,
  recordLoginAttempt,
  resolveTrustedDeviceDays,
} from '../services/loginSecurity.service.js';
import { extractDeviceContext } from '../services/deviceContext.service.js';
import { OAuth2Client } from 'google-auth-library';
import { getGoogleClientId, getPrimaryClientUrl } from '../config/env.js';
import { verifyRefreshToken } from '../utils/jwt.js';
import crypto from 'crypto';

function attachTrustedDeviceCookie(res, trustedCookie) {
  if (trustedCookie?.rawTrustToken && trustedCookie?.cookieName) {
    res.cookie(
      trustedCookie.cookieName,
      trustedCookie.rawTrustToken,
      trustedCookie.cookieOptions
    );
  }
}

// ─── Helper: Set refresh token in httpOnly cookie ──────────
const getCookieOptions = (maxAge = 0) => ({
  httpOnly: true,
  secure: process.env.NODE_ENV === 'production',
  sameSite: process.env.NODE_ENV === 'production' ? 'none' : 'lax',
  path: '/',
  ...(maxAge ? { maxAge } : {}),
});

const setRefreshCookie = (res, token, rememberMe = true) => {
  const maxAge = rememberMe ? 7 * 24 * 60 * 60 * 1000 : 24 * 60 * 60 * 1000;
  res.cookie('refreshToken', token, getCookieOptions(maxAge));
};

// POST /api/v1/auth/register
export const register = asyncHandler(async (req, res) => {
  const { username, email, password, displayName } = req.body;

  if (!username || !email || !password || !displayName) {
    return res.status(400).json({ success: false, message: 'All fields are required.' });
  }

  const user = await User.create({ username, email, password, displayName, hasLocalPassword: true });

  // Create system playlists for new user
  await Promise.all([
    Playlist.create({ name: 'Watch Later', owner: user._id, visibility: 'private', isSystem: true, systemType: 'watch_later' }),
    Playlist.create({ name: 'Liked Videos', owner: user._id, visibility: 'private', isSystem: true, systemType: 'liked_videos' }),
  ]);

  const deviceContext = extractDeviceContext(req);
  const { accessToken, refreshToken, sid } = await createUserSession({ user, req });
  const trustedCookie = await issueTrustedDevice({ user, deviceContext });
  await recordLoginAttempt({
    userId: user._id,
    attemptedIdentifier: user.email,
    authMethod: 'password',
    outcome: 'success',
    deviceContext,
  });

  setRefreshCookie(res, refreshToken);
  attachTrustedDeviceCookie(res, trustedCookie);

  return sendSuccess(
    res,
    { otpRequired: false, accessToken, sid, user: user.toPublicProfile() },
    'Account created successfully',
    201
  );
});

// POST /api/v1/auth/login
export const login = asyncHandler(async (req, res) => {
  const identifier = (req.body.email || req.body.username || req.body.identifier || '').trim();
  const { password, rememberMe } = req.body;

  if (!identifier || !password) {
    return res.status(400).json({ success: false, message: 'Email or username and password are required.' });
  }

  const deviceContext = extractDeviceContext(req);

  // Support login via either email or username (case-insensitive)
  const user = await User.findOne({
    $or: [
      { email: identifier.toLowerCase() },
      { username: identifier.toLowerCase() },
    ],
  }).select('+password');

  if (!user || !(await user.comparePassword(password))) {
    await recordLoginAttempt({
      userId: user?._id || null,
      attemptedIdentifier: identifier,
      authMethod: 'password',
      outcome: 'failed_credentials',
      deviceContext,
    });
    return res.status(401).json({ success: false, message: 'Invalid email/username or password.' });
  }

  const securityResult = await completeOrChallengeLogin({
    user,
    req,
    authMethod: 'password',
    rememberMe: rememberMe !== false,
    deviceContext,
  });

  if (securityResult.otpRequired) {
    return sendSuccess(
      res,
      {
        otpRequired: true,
        challengeToken: securityResult.challengeToken,
        channel: securityResult.channel,
        maskedDestination: securityResult.maskedDestination,
        expiresInSeconds: securityResult.expiresInSeconds,
        resendCooldownSeconds: securityResult.resendCooldownSeconds,
      },
      'Additional verification required. Please enter the verification code sent to your email.'
    );
  }

  setRefreshCookie(res, securityResult.refreshToken, rememberMe);
  attachTrustedDeviceCookie(res, securityResult.trustedCookie);

  return sendSuccess(
    res,
    {
      otpRequired: false,
      accessToken: securityResult.accessToken,
      sid: securityResult.sid,
      user: user.toPublicProfile(),
    },
    'Logged in successfully'
  );
});

// POST /api/v1/auth/google
export const googleAuth = asyncHandler(async (req, res) => {
  const token = req.body.idToken || req.body.credential;
  if (!token) {
    return res.status(400).json({ success: false, message: 'Google ID token is required.' });
  }

  const googleClientId = getGoogleClientId();
  if (!googleClientId) {
    return res.status(500).json({
      success: false,
      message: 'Google Sign-In is not configured on the server. Please set GOOGLE_CLIENT_ID in server/.env.',
    });
  }

  const deviceContext = extractDeviceContext(req);
  const client = new OAuth2Client(googleClientId);

  let payload;
  try {
    const ticket = await client.verifyIdToken({
      idToken: token,
      audience: googleClientId,
    });
    payload = ticket.getPayload();
  } catch (err) {
    await recordLoginAttempt({
      attemptedIdentifier: 'google_oauth',
      authMethod: 'google',
      outcome: 'failed_credentials',
      deviceContext,
    });
    return res.status(401).json({
      success: false,
      message: 'Invalid or expired Google authentication token. ' + (err.message || ''),
    });
  }

  if (!payload || !payload.email) {
    return res.status(400).json({
      success: false,
      message: 'Google token does not contain a verified email address.',
    });
  }

  if (payload.email_verified === false) {
    return res.status(400).json({
      success: false,
      message: 'Your Google email address has not been verified by Google.',
    });
  }

  const email = payload.email.toLowerCase();
  const name = payload.name || payload.given_name || email.split('@')[0];
  const picture = payload.picture || '';
  const googleId = payload.sub;

  // Find user by Google ID or existing email
  let user = await User.findOne({
    $or: [{ googleId }, { email }],
  });
  let isNewGoogleUser = false;

  if (user) {
    // If user was registered with email/password, link Google ID
    if (!user.googleId) {
      user.googleId = googleId;
    }
    // Update avatar if currently empty
    if ((!user.avatar?.url || user.avatar.url === '') && picture) {
      user.avatar = { url: picture, publicId: '' };
    }
    if (!user.isVerified) {
      user.isVerified = true;
    }
  } else {
    isNewGoogleUser = true;
    // Generate unique username from email prefix or name
    let baseUsername = (email.split('@')[0] || name)
      .toLowerCase()
      .replace(/[^a-z0-9_.-]/g, '')
      .slice(0, 20);

    if (baseUsername.length < 3) {
      baseUsername = `user_${baseUsername || 'vibe'}`;
    }

    let username = baseUsername;
    let counter = 1;
    while (await User.exists({ username })) {
      username = `${baseUsername.slice(0, 20)}_${counter}`;
      counter++;
    }

    const randomPassword = crypto.randomBytes(32).toString('hex');
    user = await User.create({
      username,
      email,
      displayName: name,
      password: randomPassword,
      googleId,
      hasLocalPassword: false,
      avatar: picture ? { url: picture, publicId: '' } : { url: '', publicId: '' },
      isVerified: true,
    });

    // Create system playlists for new user
    await Promise.all([
      Playlist.create({
        name: 'Watch Later',
        owner: user._id,
        visibility: 'private',
        isSystem: true,
        systemType: 'watch_later',
      }),
      Playlist.create({
        name: 'Liked Videos',
        owner: user._id,
        visibility: 'private',
        isSystem: true,
        systemType: 'liked_videos',
      }),
    ]);
  }

  await user.save({ validateBeforeSave: false });

  if (isNewGoogleUser) {
    const { accessToken, refreshToken: newRefreshToken, sid } = await createUserSession({ user, req });
    const trustedCookie = await issueTrustedDevice({ user, deviceContext });
    await recordLoginAttempt({
      userId: user._id,
      attemptedIdentifier: user.email,
      authMethod: 'google',
      outcome: 'success',
      deviceContext,
    });

    setRefreshCookie(res, newRefreshToken);
    attachTrustedDeviceCookie(res, trustedCookie);

    return sendSuccess(
      res,
      { otpRequired: false, accessToken, sid, user: user.toPublicProfile() },
      'Google authentication successful'
    );
  }

  const securityResult = await completeOrChallengeLogin({
    user,
    req,
    authMethod: 'google',
    rememberMe: true,
    deviceContext,
  });

  if (securityResult.otpRequired) {
    return sendSuccess(
      res,
      {
        otpRequired: true,
        challengeToken: securityResult.challengeToken,
        channel: securityResult.channel,
        maskedDestination: securityResult.maskedDestination,
        expiresInSeconds: securityResult.expiresInSeconds,
        resendCooldownSeconds: securityResult.resendCooldownSeconds,
      },
      'Additional verification required. Please enter the verification code sent to your email.'
    );
  }

  setRefreshCookie(res, securityResult.refreshToken);
  attachTrustedDeviceCookie(res, securityResult.trustedCookie);

  return sendSuccess(
    res,
    {
      otpRequired: false,
      accessToken: securityResult.accessToken,
      sid: securityResult.sid,
      user: user.toPublicProfile(),
    },
    'Google authentication successful'
  );
});

// POST /api/v1/auth/otp/verify
export const verifyLoginOtp = asyncHandler(async (req, res) => {
  const { challengeToken, otp, trustDevice = false } = req.body || {};
  const result = await verifyOtpChallenge({
    challengeToken,
    otp,
    trustDevice: Boolean(trustDevice),
    req,
  });

  setRefreshCookie(res, result.refreshToken, result.rememberMe);
  attachTrustedDeviceCookie(res, result.trustedCookie);

  return sendSuccess(
    res,
    {
      otpRequired: false,
      accessToken: result.accessToken,
      sid: result.sid,
      trustedDeviceAdded: Boolean(result.trustedCookie),
      user: result.user.toPublicProfile(),
    },
    'Verification successful. Logged in securely.'
  );
});

// POST /api/v1/auth/otp/resend
export const resendLoginOtp = asyncHandler(async (req, res) => {
  const { challengeToken } = req.body || {};
  try {
    const result = await resendOtpChallenge({ challengeToken, req });
    return sendSuccess(res, result, 'A new verification code has been sent to your email.');
  } catch (err) {
    const status = err.statusCode || 500;
    return res.status(status).json({
      success: false,
      message: err.message || 'Failed to resend verification code.',
      ...(err.code ? { code: err.code } : {}),
      ...(err.retryAfterSeconds ? { retryAfterSeconds: err.retryAfterSeconds } : {}),
    });
  }
});

// GET /api/v1/auth/trusted-devices
export const getMyTrustedDevices = asyncHandler(async (req, res) => {
  const now = new Date();
  const maxTrustedDeviceDays = Math.min(
    90,
    Math.max(1, Number.parseInt(process.env.MAX_TRUSTED_DEVICE_DAYS || '90', 10) || 90)
  );
  const devices = await TrustedDevice.find({
    userId: req.user._id,
    revokedAt: null,
    trustedUntil: { $gt: now },
  })
    .sort({ lastSeenAt: -1 })
    .lean();

  const sanitized = devices.map((d) => ({
    id: d._id,
    deviceLabel: d.deviceLabel,
    browser: d.browser,
    os: d.os,
    device: d.device,
    trustedIp: d.trustedIp,
    location: d.location,
    trustedUntil: d.trustedUntil,
    lastSeenAt: d.lastSeenAt,
    createdAt: d.createdAt,
  }));

  return sendSuccess(res, {
    devices: sanitized,
    total: sanitized.length,
    trustedDeviceDurationDays: resolveTrustedDeviceDays(req.user),
    maxTrustedDeviceDays,
  });
});

// PATCH /api/v1/auth/trusted-devices/preferences
export const updateTrustedDevicePreferences = asyncHandler(async (req, res) => {
  const maxTrustedDeviceDays = Math.min(
    90,
    Math.max(1, Number.parseInt(process.env.MAX_TRUSTED_DEVICE_DAYS || '90', 10) || 90)
  );
  const raw = req.body?.trustedDeviceDurationDays;

  if (
    raw === undefined ||
    raw === null ||
    typeof raw === 'boolean' ||
    (typeof raw === 'string' && !/^\d+$/.test(raw.trim())) ||
    typeof raw === 'object'
  ) {
    return res.status(400).json({
      success: false,
      message: `Trusted device duration must be a whole integer between 1 and ${maxTrustedDeviceDays} days.`,
    });
  }

  const parsedDays = Number(raw);
  if (!Number.isInteger(parsedDays) || parsedDays < 1 || parsedDays > maxTrustedDeviceDays) {
    return res.status(400).json({
      success: false,
      message: `Trusted device duration must be between 1 and ${maxTrustedDeviceDays} days.`,
    });
  }

  const updatedUser = await User.findByIdAndUpdate(
    req.user._id,
    { $set: { trustedDeviceDurationDays: parsedDays } },
    { returnDocument: 'after', runValidators: true }
  );

  if (!updatedUser) {
    return res.status(404).json({ success: false, message: 'User not found.' });
  }

  return sendSuccess(
    res,
    {
      trustedDeviceDurationDays: resolveTrustedDeviceDays(updatedUser),
      maxTrustedDeviceDays,
    },
    'Trusted device duration preference updated. Future trusted devices will use this duration.'
  );
});

// DELETE /api/v1/auth/trusted-devices/:deviceId
export const revokeMyTrustedDevice = asyncHandler(async (req, res) => {
  const { deviceId } = req.params;
  const revoked = await TrustedDevice.findOneAndUpdate(
    { _id: deviceId, userId: req.user._id, revokedAt: null },
    { $set: { revokedAt: new Date() } },
    { returnDocument: 'after' }
  );

  if (!revoked) {
    return res.status(404).json({ success: false, message: 'Active trusted device not found.' });
  }

  return sendSuccess(res, { id: deviceId, revoked: true }, 'Trusted device revoked successfully');
});

// GET /api/v1/auth/login-history
export const getMyLoginHistory = asyncHandler(async (req, res) => {
  const { page, limit, skip } = getPagination(req.query || {});
  const filter = { userId: req.user._id };

  const [items, total] = await Promise.all([
    LoginAttempt.find(filter).sort({ timestamp: -1 }).skip(skip).limit(limit).lean(),
    LoginAttempt.countDocuments(filter),
  ]);

  return sendSuccess(res, {
    history: items,
    pagination: buildPaginationMeta(total, page, limit),
  });
});

// POST /api/v1/auth/logout
export const logout = asyncHandler(async (req, res) => {
  const { allSessions = false } = req.body || {};

  if (req.user?._id) {
    if (allSessions === true) {
      await revokeAllUserSessions(req.user._id);
    } else if (req.sessionId) {
      await revokeSessionBySid(req.user._id, req.sessionId);
    } else {
      const rawRefresh = req.cookies?.refreshToken || req.body?.refreshToken;
      if (rawRefresh) {
        await revokeSessionByRefreshToken(req.user._id, rawRefresh);
      } else {
        await User.findByIdAndUpdate(req.user._id, { refreshToken: '' });
      }
    }
  } else {
    // Allow clean logout even when the short-lived accessToken has already expired
    const rawRefresh = req.cookies?.refreshToken || req.body?.refreshToken;
    if (rawRefresh && typeof rawRefresh === 'string') {
      try {
        const decoded = verifyRefreshToken(rawRefresh);
        if (decoded?._id) {
          if (allSessions === true) {
            await revokeAllUserSessions(decoded._id);
          } else if (decoded.sid) {
            await revokeSessionBySid(decoded._id, decoded.sid);
          } else {
            await revokeSessionByRefreshToken(decoded._id, rawRefresh);
          }
        }
      } catch {
        // Expired or invalid refresh cookie — still clear the client cookie safely
      }
    }
  }

  res.clearCookie('refreshToken', getCookieOptions(0));
  return sendSuccess(
    res,
    { revokedAll: allSessions === true, revokedSid: allSessions === true ? null : req.sessionId || null },
    allSessions === true ? 'Logged out of all sessions successfully' : 'Logged out successfully'
  );
});

// POST /api/v1/auth/logout-all
export const logoutAllSessions = asyncHandler(async (req, res) => {
  const { exceptCurrent = false } = req.body || {};
  const result = await revokeAllUserSessions(req.user._id, {
    exceptSid: exceptCurrent && req.sessionId ? req.sessionId : null,
  });

  if (!exceptCurrent) {
    res.clearCookie('refreshToken', getCookieOptions(0));
  }

  return sendSuccess(
    res,
    { revokedCount: result.revokedCount, exceptCurrent: Boolean(exceptCurrent) },
    exceptCurrent
      ? 'All other sessions have been revoked'
      : 'All active sessions have been revoked'
  );
});

// GET /api/v1/auth/sessions
export const getMySessions = asyncHandler(async (req, res) => {
  const sessions = await listActiveUserSessions(req.user._id, req.sessionId);
  return sendSuccess(res, { sessions, total: sessions.length });
});

// DELETE /api/v1/auth/sessions/:sid
export const revokeMySession = asyncHandler(async (req, res) => {
  const targetSid = String(req.params.sid || '').trim();
  if (!targetSid) {
    return res.status(400).json({ success: false, message: 'Session identifier is required.' });
  }

  const revoked = await revokeSessionBySid(req.user._id, targetSid);
  if (!revoked) {
    return res.status(404).json({ success: false, message: 'Active session not found.' });
  }

  if (req.sessionId && targetSid === req.sessionId) {
    res.clearCookie('refreshToken', getCookieOptions(0));
  }

  return sendSuccess(res, { sid: targetSid, revoked: true }, 'Session revoked successfully');
});

// POST /api/v1/auth/refresh
export const refreshToken = asyncHandler(async (req, res) => {
  const token = req.cookies?.refreshToken || req.body?.refreshToken;
  const result = await rotateSessionRefreshToken(token, req);

  setRefreshCookie(res, result.refreshToken);
  return sendSuccess(
    res,
    { accessToken: result.accessToken, sid: result.sid, user: result.user.toPublicProfile() },
    'Token refreshed'
  );
});

// GET /api/v1/auth/me
export const getMe = asyncHandler(async (req, res) => {
  return sendSuccess(res, { user: req.user.toPublicProfile() });
});

// PATCH /api/v1/auth/change-password
export const changePassword = asyncHandler(async (req, res) => {
  const { currentPassword, newPassword } = req.body || {};
  if (
    typeof currentPassword !== 'string' ||
    !currentPassword ||
    typeof newPassword !== 'string' ||
    newPassword.length < 8
  ) {
    return res.status(400).json({
      success: false,
      message: 'Current password and a new password of at least 8 characters are required.',
    });
  }

  const user = await User.findById(req.user._id).select('+password');
  if (!user) {
    return res.status(404).json({ success: false, message: 'User not found.' });
  }

  if (user.hasLocalPassword === false) {
    return res.status(400).json({
      success: false,
      message: 'Google-only accounts do not use a local password. Sign in with Google instead.',
    });
  }

  if (!(await user.comparePassword(currentPassword))) {
    return res.status(401).json({ success: false, message: 'Current password is incorrect.' });
  }

  user.password = newPassword;
  user.hasLocalPassword = true;
  await user.save();

  // Security policy: revoke all active sessions & clear refresh cookie on password change
  await revokeAllUserSessions(user._id);
  res.clearCookie('refreshToken', getCookieOptions(0));

  return sendSuccess(
    res,
    { sessionsRevoked: true },
    'Password changed successfully. All active sessions have been signed out.'
  );
});

// POST /api/v1/auth/forgot-password
export const forgotPassword = asyncHandler(async (req, res) => {
  const { email } = req.body;

  if (!email || !email.trim()) {
    return res.status(400).json({ success: false, message: 'Please provide an email address.' });
  }

  const user = await User.findOne({ email: email.trim().toLowerCase() });
  if (!user) {
    // For security, do not disclose whether user exists
    return sendSuccess(res, {}, 'If an account exists with that email, password reset instructions have been generated.');
  }

  // Generate reset token
  const resetToken = user.getResetPasswordToken();
  await user.save({ validateBeforeSave: false });

  const clientBaseUrl = getPrimaryClientUrl();
  const resetUrl = `${clientBaseUrl}/reset-password/${resetToken}`;

  // Log audit info safely without leaking credentials
  console.log(`[auth]: Password reset token created for user ${user._id}`);

  const responseData = {
    message: 'If an account exists with that email, password reset instructions have been generated.',
  };
  if (process.env.NODE_ENV !== 'production') {
    responseData.resetToken = resetToken;
    responseData.resetUrl = resetUrl;
  }

  return sendSuccess(res, responseData, 'Password reset instructions generated.');
});

// POST /api/v1/auth/reset-password/:token
export const resetPassword = asyncHandler(async (req, res) => {
  const { token } = req.params;
  const { password } = req.body;

  if (!password || password.length < 8) {
    return res.status(400).json({ success: false, message: 'Password must be at least 8 characters long.' });
  }

  // Hash the token from url to match stored hash
  const resetPasswordToken = crypto.createHash('sha256').update(token).digest('hex');

  const user = await User.findOne({
    resetPasswordToken,
    resetPasswordExpire: { $gt: Date.now() },
  }).select('+resetPasswordToken +resetPasswordExpire');

  if (!user) {
    return res.status(400).json({ success: false, message: 'Invalid or expired password reset token.' });
  }

  // Set new password
  user.password = password;
  user.hasLocalPassword = true;
  user.resetPasswordToken = undefined;
  user.resetPasswordExpire = undefined;
  await user.save(); // triggers bcrypt hash in pre-save

  // Invalidate prior sessions on password reset before creating a fresh recovery session
  await revokeAllUserSessions(user._id);
  const { accessToken, refreshToken: newRefreshToken, sid } = await createUserSession({ user, req });

  setRefreshCookie(res, newRefreshToken);

  return sendSuccess(res, { accessToken, sid, user: user.toPublicProfile() }, 'Password reset successfully');
});
