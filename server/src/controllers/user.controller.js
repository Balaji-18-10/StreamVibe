import validator from 'validator';
import User from '../models/User.model.js';
import Video from '../models/Video.model.js';
import Playlist from '../models/Playlist.model.js';
import Subscription from '../models/Subscription.model.js';
import Notification from '../models/Notification.model.js';
import UserSession from '../models/UserSession.model.js';
import TrustedDevice from '../models/TrustedDevice.model.js';
import OtpChallenge from '../models/OtpChallenge.model.js';
import { asyncHandler, sendSuccess, getPagination, buildPaginationMeta } from '../utils/apiHelpers.js';
import { uploadToCloudinary, deleteFromCloudinary } from '../config/cloudinary.js';
import { isValidLanguageCode } from '../utils/commentHelpers.js';
import { revokeAllUserSessions } from '../services/session.service.js';
import {
  getTrustedDeviceCookieName,
  getTrustedDeviceCookieOptions,
  initiateAccountDeletionOtp,
  verifyAccountDeletionOtp,
} from '../services/loginSecurity.service.js';
import { OAuth2Client } from 'google-auth-library';
import { getGoogleClientId } from '../config/env.js';
import {
  resolveTheme,
  VALID_THEME_PREFERENCES,
} from '../services/themePolicy.service.js';

// GET /api/v1/users/:username
export const getChannel = asyncHandler(async (req, res) => {
  const user = await User.findOne({ username: req.params.username.replace('@', '') });
  if (!user) return res.status(404).json({ success: false, message: 'Channel not found.' });
  return sendSuccess(res, { channel: user.toPublicProfile() });
});

// PATCH /api/v1/users/me/profile
export const updateProfile = asyncHandler(async (req, res) => {
  const { displayName, username, email, bio, links, preferredLanguage, themePreference } = req.body;
  const user = await User.findById(req.user._id);
  if (!user) {
    return res.status(404).json({ success: false, message: 'User not found.' });
  }

  if (themePreference !== undefined) {
    const cleanThemePref = String(themePreference).trim().toLowerCase();
    if (!VALID_THEME_PREFERENCES.includes(cleanThemePref)) {
      return res.status(400).json({
        success: false,
        message: 'Invalid theme preference. Allowed values: auto, light, dark.',
      });
    }
    user.themePreference = cleanThemePref;
    user.activeTheme = resolveTheme({ themePreference: cleanThemePref }).activeTheme;
  } else if ((user.themePreference || 'auto') === 'auto') {
    user.activeTheme = resolveTheme({ themePreference: 'auto' }).activeTheme;
  }

  if (preferredLanguage !== undefined) {
    const cleanLang = String(preferredLanguage).trim().toLowerCase();
    if (!isValidLanguageCode(cleanLang)) {
      return res.status(400).json({ success: false, message: 'Unsupported language code.' });
    }
    user.preferredLanguage = cleanLang;
  }

  if (displayName !== undefined) {
    const trimmed = displayName.trim();
    if (!trimmed) {
      return res.status(400).json({ success: false, message: 'Display name cannot be empty.' });
    }
    if (trimmed.length > 50) {
      return res.status(400).json({ success: false, message: 'Display name cannot exceed 50 characters.' });
    }
    user.displayName = trimmed;
  }

  if (username !== undefined && username.trim().toLowerCase() !== user.username) {
    const cleanUsername = username.trim().toLowerCase().replace(/\s+/g, '');
    if (cleanUsername.length < 3 || cleanUsername.length > 30) {
      return res.status(400).json({ success: false, message: 'Username must be between 3 and 30 characters.' });
    }
    if (!/^[a-z0-9_.-]+$/.test(cleanUsername)) {
      return res.status(400).json({
        success: false,
        message: 'Username can only contain letters, numbers, underscores, dots and hyphens.',
      });
    }
    const existing = await User.findOne({ username: cleanUsername, _id: { $ne: user._id } });
    if (existing) {
      return res.status(400).json({ success: false, message: 'Username is already taken.' });
    }
    user.username = cleanUsername;
  }

  if (email !== undefined && email.trim().toLowerCase() !== user.email) {
    const cleanEmail = email.trim().toLowerCase();
    if (!validator.isEmail(cleanEmail)) {
      return res.status(400).json({ success: false, message: 'Please provide a valid email address.' });
    }
    const existing = await User.findOne({ email: cleanEmail, _id: { $ne: user._id } });
    if (existing) {
      return res.status(400).json({ success: false, message: 'Email address is already in use.' });
    }
    user.email = cleanEmail;
  }

  if (bio !== undefined) {
    if (bio.length > 1000) {
      return res.status(400).json({ success: false, message: 'Bio cannot exceed 1000 characters.' });
    }
    user.bio = bio;
  }

  if (links !== undefined && typeof links === 'object') {
    user.links = {
      website: links.website !== undefined ? links.website.trim() : (user.links?.website || ''),
      twitter: links.twitter !== undefined ? links.twitter.trim() : (user.links?.twitter || ''),
      instagram: links.instagram !== undefined ? links.instagram.trim() : (user.links?.instagram || ''),
    };
  }

  await user.save({ validateBeforeSave: false });
  return sendSuccess(res, { user: user.toPublicProfile() }, 'Profile updated');
});

// POST /api/v1/users/me/delete-otp
export const requestDeleteAccountOtp = asyncHandler(async (req, res) => {
  const user = await User.findById(req.user._id);
  if (!user) {
    return res.status(404).json({ success: false, message: 'User not found.' });
  }

  const challenge = await initiateAccountDeletionOtp({ user, req });
  return sendSuccess(
    res,
    challenge,
    'Verification code sent to your email to confirm account deletion.'
  );
});

// DELETE /api/v1/users/me
export const deleteAccount = asyncHandler(async (req, res) => {
  const { password, idToken, credential, challengeToken, otp } = req.body || {};
  const user = await User.findById(req.user._id).select('+password');
  if (!user) {
    return res.status(404).json({ success: false, message: 'User not found.' });
  }

  const hasPassword = typeof password === 'string' && password.length > 0;
  const rawGoogleToken = typeof (idToken || credential) === 'string' ? (idToken || credential).trim() : '';
  const isGoogleOnly = user.hasLocalPassword === false && Boolean(user.googleId);

  let verified = false;

  if (!user.googleId) {
    // Password-based account: require non-empty valid current password
    if (!hasPassword) {
      return res.status(400).json({
        success: false,
        message: 'Current password is required to delete your account.',
      });
    }
    if (!(await user.comparePassword(password))) {
      return res.status(401).json({
        success: false,
        message: 'Incorrect password. Account deletion aborted.',
      });
    }
    verified = true;
  } else {
    // Google-only or Google-linked account: require password (when local password exists),
    // fresh Google re-authentication ID token, or scoped Email OTP verification
    if (!isGoogleOnly && hasPassword) {
      if (!(await user.comparePassword(password))) {
        return res.status(401).json({
          success: false,
          message: 'Incorrect password. Account deletion aborted.',
        });
      }
      verified = true;
    } else if (rawGoogleToken) {
      const googleClientId = getGoogleClientId();
      if (!googleClientId) {
        return res.status(503).json({
          success: false,
          message: 'Google re-verification is unavailable on the server. Use Email OTP confirmation instead.',
        });
      }
      let payload;
      try {
        const client = new OAuth2Client(googleClientId);
        const ticket = await client.verifyIdToken({
          idToken: rawGoogleToken,
          audience: googleClientId,
        });
        payload = ticket.getPayload();
      } catch {
        return res.status(401).json({
          success: false,
          message: 'Invalid or expired Google verification token. Account deletion aborted.',
        });
      }

      const tokenAgeSeconds = payload?.iat ? Math.floor(Date.now() / 1000) - payload.iat : Infinity;
      if (
        !payload ||
        payload.sub !== user.googleId ||
        payload.email?.toLowerCase() !== user.email ||
        payload.email_verified === false ||
        tokenAgeSeconds > 300
      ) {
        return res.status(401).json({
          success: false,
          message: 'Google verification does not match this account or has expired.',
        });
      }
      verified = true;
    } else if (challengeToken && otp) {
      await verifyAccountDeletionOtp({ user, challengeToken, otp, req });
      verified = true;
    }

    if (!verified) {
      return res.status(400).json({
        success: false,
        message: isGoogleOnly
          ? 'Verification required: confirm via Email OTP or fresh Google Sign-In before deleting your account.'
          : 'Re-verification is required before deleting your account.',
      });
    }
  }

  // Delete user's playlists
  await Playlist.deleteMany({ owner: user._id });
  // Clean up subscriptions
  await Subscription.deleteMany({ $or: [{ subscriber: user._id }, { channel: user._id }] });
  // Clean up notifications
  await Notification.deleteMany({ $or: [{ recipient: user._id }, { sender: user._id }] });

  if (user.avatar?.publicId) {
    try { await deleteFromCloudinary(user.avatar.publicId); } catch {}
  }
  if (user.banner?.publicId) {
    try { await deleteFromCloudinary(user.banner.publicId); } catch {}
  }

  // Revoke active sessions + disconnect live Socket.IO connections and delete auth/security records
  await revokeAllUserSessions(user._id).catch(() => {});
  await Promise.allSettled([
    UserSession.deleteMany({ userId: user._id }),
    TrustedDevice.deleteMany({ userId: user._id }),
    OtpChallenge.deleteMany({ userId: user._id }),
  ]);

  await user.deleteOne();

  const isProd = process.env.NODE_ENV === 'production';
  res.clearCookie('refreshToken', {
    httpOnly: true,
    secure: isProd,
    sameSite: isProd ? 'none' : 'lax',
    path: '/',
  });
  res.clearCookie(getTrustedDeviceCookieName(), getTrustedDeviceCookieOptions(null));
  return sendSuccess(res, {}, 'Account permanently deleted');
});

// PATCH /api/v1/users/me/avatar
export const updateAvatar = asyncHandler(async (req, res) => {
  if (!req.file) return res.status(400).json({ success: false, message: 'No image provided.' });

  const user = await User.findById(req.user._id);
  // Delete old avatar
  if (user.avatar?.publicId) await deleteFromCloudinary(user.avatar.publicId);

  const result = await uploadToCloudinary(req.file.buffer, 'streamvibe/avatars', {
    width: 400, height: 400, crop: 'fill', gravity: 'face',
  });

  user.avatar = { url: result.secure_url, publicId: result.public_id };
  await user.save({ validateBeforeSave: false });
  return sendSuccess(res, { avatar: user.avatar }, 'Avatar updated');
});

// PATCH /api/v1/users/me/banner
export const updateBanner = asyncHandler(async (req, res) => {
  if (!req.file) return res.status(400).json({ success: false, message: 'No image provided.' });

  const user = await User.findById(req.user._id);
  if (user.banner?.publicId) await deleteFromCloudinary(user.banner.publicId);

  const result = await uploadToCloudinary(req.file.buffer, 'streamvibe/banners', {
    width: 2560, height: 424, crop: 'fill',
  });

  user.banner = { url: result.secure_url, publicId: result.public_id };
  await user.save({ validateBeforeSave: false });
  return sendSuccess(res, { banner: user.banner }, 'Banner updated');
});

// GET /api/v1/users/me/history
export const getWatchHistory = asyncHandler(async (req, res) => {
  const { page, limit, skip } = getPagination(req.query);
  const rawUser = await User.findById(req.user._id, 'watchHistory');
  if (!rawUser) {
    return res.status(404).json({ success: false, message: 'User not found.' });
  }

  const total = rawUser.watchHistory?.length || 0;

  const user = await User.findById(req.user._id).populate({
    path: 'watchHistory',
    select: 'title description thumbnail videoFile.duration views createdAt owner',
    populate: { path: 'owner', select: 'username displayName avatar' },
    options: { skip, limit },
  });

  const validVideos = (user.watchHistory || []).filter(Boolean);

  return sendSuccess(res, {
    videos: validVideos,
    pagination: buildPaginationMeta(total, page, limit),
  });
});

// DELETE /api/v1/users/me/history/:videoId
export const removeFromWatchHistory = asyncHandler(async (req, res) => {
  const { videoId } = req.params;
  await User.findByIdAndUpdate(req.user._id, {
    $pull: { watchHistory: videoId },
  });
  return sendSuccess(res, {}, 'Video removed from watch history');
});

// DELETE /api/v1/users/me/history
export const clearWatchHistory = asyncHandler(async (req, res) => {
  await User.findByIdAndUpdate(req.user._id, { watchHistory: [] });
  return sendSuccess(res, {}, 'Watch history cleared');
});

// GET /api/v1/users/:username/playlists
export const getUserPlaylists = asyncHandler(async (req, res) => {
  const user = await User.findOne({ username: req.params.username.replace('@', '') }, '_id');
  if (!user) return res.status(404).json({ success: false, message: 'Channel not found.' });

  const playlists = await Playlist.find({
    owner: user._id,
    visibility: 'public',
    isSystem: false,
  }).sort({ createdAt: -1 });

  return sendSuccess(res, { playlists });
});
