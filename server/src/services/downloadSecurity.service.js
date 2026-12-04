import crypto from 'crypto';
import mongoose from 'mongoose';
import RegisteredDevice from '../models/RegisteredDevice.model.js';
import VideoDownload from '../models/VideoDownload.model.js';
import RateLimitRecord from '../models/RateLimitRecord.model.js';
import {
  DOWNLOAD_SESSION_EXPIRY_MINUTES,
  DOWNLOAD_RATE_LIMIT,
} from '../config/downloadEntitlement.config.js';
import logger from '../utils/logger.js';

/**
 * Extracts OS, browser, and deviceType from User-Agent.
 * @param {string} ua 
 * @returns {{ browser: string, operatingSystem: string, deviceType: string }}
 */
export function parseDeviceAndOS(ua = '') {
  if (!ua || typeof ua !== 'string') {
    return { browser: 'Unknown Browser', operatingSystem: 'Unknown OS', deviceType: 'browser' };
  }

  // Detect Operating System
  let operatingSystem = 'Unknown OS';
  if (/Windows NT 10.0/i.test(ua)) operatingSystem = 'Windows 10/11';
  else if (/Windows/i.test(ua)) operatingSystem = 'Windows';
  else if (/Macintosh|Mac OS X/i.test(ua)) operatingSystem = 'macOS';
  else if (/iPhone|iPad|iPod/i.test(ua)) operatingSystem = 'iOS';
  else if (/Android/i.test(ua)) operatingSystem = 'Android';
  else if (/Linux/i.test(ua)) operatingSystem = 'Linux';

  // Detect Device Type
  let deviceType = 'desktop';
  if (/iPad|Tablet/i.test(ua)) deviceType = 'tablet';
  else if (/Mobile|Android|iPhone/i.test(ua)) deviceType = 'mobile';

  // Detect Browser
  let browser = 'Unknown Browser';
  if (/Edg\//i.test(ua)) browser = 'Microsoft Edge';
  else if (/OPR\//i.test(ua) || /Opera/i.test(ua)) browser = 'Opera';
  else if (/Chrome\//i.test(ua) && !/Chromium/i.test(ua)) browser = 'Google Chrome';
  else if (/Firefox\//i.test(ua)) browser = 'Mozilla Firefox';
  else if (/Safari\//i.test(ua) && !/Chrome/i.test(ua)) browser = 'Apple Safari';

  return { browser, operatingSystem, deviceType };
}

/**
 * Generates an auxiliary risk signal hash from device identifier and basic User-Agent.
 * NOTE: This client environment fingerprint is NOT tamper-proof authentication and is used solely
 * as an auxiliary risk signal/heuristic. The authoritative security boundary is authenticated user
 * identity and the RegisteredDevice database record state.
 * 
 * @param {string} deviceId 
 * @param {string} userAgent 
 * @returns {string}
 */
export function generateFingerprintHash(deviceId, userAgent = '') {
  return crypto
    .createHash('sha256')
    .update(`${deviceId}:${userAgent.slice(0, 60)}`)
    .digest('hex');
}

/**
 * Registers a new device or updates lastSeen timestamp on an existing device.
 * Authenticated device registration is preserved without unapproved subscription-based device limits.
 * 
 * @param {object} params
 * @param {string|mongoose.Types.ObjectId} params.userId
 * @param {string} params.deviceId
 * @param {string} [params.deviceName]
 * @param {string} [params.userAgent]
 * @param {string} [params.ip]
 * @returns {Promise<{ device: object, isAllowed: boolean, reason?: string }>}
 */
export async function registerOrTouchDevice({
  userId,
  deviceId,
  deviceName,
  userAgent = '',
  ip = '',
}) {
  if (!deviceId || typeof deviceId !== 'string') {
    return { isAllowed: true, device: null }; // Optional device registration
  }

  const cleanDeviceId = deviceId.trim();
  const { browser, operatingSystem, deviceType } = parseDeviceAndOS(userAgent);
  const fingerprintHash = generateFingerprintHash(cleanDeviceId, userAgent);

  // Check if device already exists for this user
  let device = await RegisteredDevice.findOne({
    user: userId,
    deviceId: cleanDeviceId,
  });

  if (device) {
    if (!device.isActive) {
      return {
        isAllowed: false,
        device,
        reason: 'This device has been revoked and cannot be used for downloads. Please register a new device.',
      };
    }

    // Touch device
    device.lastSeenAt = new Date();
    device.browser = browser;
    device.operatingSystem = operatingSystem;
    if (deviceName && deviceName.trim()) {
      device.deviceName = deviceName.trim();
    }
    await device.save();
    return { isAllowed: true, device };
  }

  // Create new registered device (no unapproved subscription-tier device caps)
  const defaultName = `${browser} on ${operatingSystem}`;
  device = await RegisteredDevice.create({
    user: userId,
    deviceId: cleanDeviceId,
    deviceName: deviceName?.trim() || defaultName,
    deviceType,
    browser,
    operatingSystem,
    lastSeenAt: new Date(),
    registeredAt: new Date(),
    isActive: true,
    fingerprintHash,
  });

  return { isAllowed: true, device };
}

/**
 * Returns all registered devices for a user.
 * 
 * @param {object} params
 * @param {object} params.user - Authenticated user
 * @param {string} [params.targetUserId] - Admin filter
 * @returns {Promise<object[]>}
 */
export async function getUserDevices({ user, targetUserId }) {
  let userFilter = user._id;
  if (user.role === 'admin' && targetUserId && mongoose.isValidObjectId(targetUserId)) {
    userFilter = targetUserId;
  }

  const devices = await RegisteredDevice.find({ user: userFilter })
    .sort({ lastSeenAt: -1 })
    .select('-fingerprintHash')
    .lean();

  return devices;
}

/**
 * Revokes a registered device and cancels any in-flight downloads on it.
 * 
 * @param {object} params
 * @param {object} params.user
 * @param {string} params.deviceId
 * @returns {Promise<{ success: boolean, device: object }>}
 */
export async function revokeDevice({ user, deviceId }) {
  if (!deviceId) {
    const error = new Error('Device ID is required');
    error.statusCode = 400;
    throw error;
  }

  const query = { deviceId: deviceId.trim() };
  if (user.role !== 'admin') {
    query.user = user._id;
  }

  const device = await RegisteredDevice.findOne(query);
  if (!device) {
    const error = new Error('Registered device not found');
    error.statusCode = 404;
    throw error;
  }

  device.isActive = false;
  device.revokedAt = new Date();
  device.revokedBy = user._id;
  await device.save();

  // Cancel any active in-flight downloads associated with this device
  await VideoDownload.updateMany(
    {
      user: device.user,
      registeredDevice: device._id,
      status: { $in: ['pending', 'processing'] },
    },
    {
      $set: {
        status: 'cancelled',
        failureReason: 'Associated registered device was revoked',
        sessionExpiresAt: new Date(0),
      },
    }
  );

  return { success: true, device };
}

/**
 * Generates a short-lived cryptographic download session token.
 * 
 * @param {string|mongoose.Types.ObjectId} downloadId
 * @param {string|mongoose.Types.ObjectId} userId
 * @returns {{ sessionToken: string, sessionExpiresAt: Date }}
 */
export function generateDownloadSessionToken(downloadId, userId) {
  const nonce = crypto.randomBytes(24).toString('hex');
  const sessionToken = `dl_sec_${nonce}`;
  const sessionExpiresAt = new Date(Date.now() + DOWNLOAD_SESSION_EXPIRY_MINUTES * 60 * 1000);
  return { sessionToken, sessionExpiresAt };
}

/**
 * Validates a download session token, expiry, user ownership, and registered device status.
 * 
 * @param {object} params
 * @param {object} params.download - VideoDownload document
 * @param {string} [params.token] - Session token from query or header
 * @param {object} params.user - Authenticated user
 * @returns {Promise<{ valid: boolean, reason?: string }>}
 */
export async function validateDownloadSession({ download, token, user }) {
  if (!download) {
    return { valid: false, reason: 'Download record not found' };
  }

  // 1. Ownership check
  const isOwner = download.user?.toString() === user._id.toString();
  const isAdmin = user.role === 'admin';
  if (!isOwner && !isAdmin) {
    return { valid: false, reason: 'You do not own this download authorization' };
  }

  // 2. State check
  if (download.status === 'cancelled' || download.status === 'failed') {
    return { valid: false, reason: `Download has been ${download.status}` };
  }

  // 3. Expiry check
  if (download.sessionExpiresAt && new Date(download.sessionExpiresAt).getTime() < Date.now()) {
    return { valid: false, reason: 'Download session has expired. Please refresh your download authorization.' };
  }

  // 4. Token match check (if sessionToken was generated on record)
  if (download.sessionToken && token && download.sessionToken !== token) {
    return { valid: false, reason: 'Invalid download session token' };
  }

  // 5. Device active check (if device was bound)
  if (download.registeredDevice) {
    const boundDevice = await RegisteredDevice.findById(download.registeredDevice);
    if (boundDevice && !boundDevice.isActive) {
      return { valid: false, reason: 'The registered device associated with this download has been revoked' };
    }
  }

  return { valid: true };
}

/**
 * Persistent distributed rate limiter for download operations.
 * Protects against rapid repeated requests, parallel bursting, and abusive automated scripts.
 * Shared across instances via MongoDB RateLimitRecord.
 * 
 * @param {object} params
 * @param {string} params.userId
 * @param {string} params.clientIp
 * @returns {Promise<{ allowed: boolean, retryAfterSeconds?: number, reason?: string }>}
 */
export async function checkDownloadRateLimit({ userId, clientIp = '127.0.0.1' }) {
  const key = `dl:user:${userId}`;
  const now = Date.now();
  const windowMs = DOWNLOAD_RATE_LIMIT.windowMs;
  const maxRequests = DOWNLOAD_RATE_LIMIT.maxRequestsPerMinute;
  const rapidIntervalMs = DOWNLOAD_RATE_LIMIT.rapidIntervalMs;

  // 1. Check max parallel in-flight active downloads
  const activeDownloadsCount = await VideoDownload.countDocuments({
    user: userId,
    status: 'processing',
  });

  if (activeDownloadsCount >= DOWNLOAD_RATE_LIMIT.maxParallelActive) {
    return {
      allowed: false,
      retryAfterSeconds: 5,
      reason: `You have ${activeDownloadsCount} active downloads in progress. Please wait for an existing download to finish.`,
    };
  }

  // 2. Fetch or create distributed rate limit record
  let record = await RateLimitRecord.findOne({ key });
  if (!record) {
    record = new RateLimitRecord({
      key,
      lastSubmission: new Date(now),
      history: [new Date(now)],
      violations: [],
      expiresAt: new Date(now + 10 * 60 * 1000), // 10 min TTL
    });
    await record.save();
    return { allowed: true };
  }

  // Filter history to current window
  const recentHistory = (record.history || []).filter(
    (ts) => now - new Date(ts).getTime() < windowMs
  );

  // Check rapid consecutive requests
  const lastTime = new Date(record.lastSubmission || 0).getTime();
  const elapsedSinceLast = now - lastTime;

  if (recentHistory.length >= 3 && elapsedSinceLast < rapidIntervalMs) {
    // Record violation and apply progressive cooldown when repeated
    const recentViolations = (record.violations || []).filter(
      (ts) => now - new Date(ts).getTime() < 10 * 1000
    );
    recentViolations.push(new Date(now));
    record.violations = recentViolations;

    if (recentViolations.length >= 3) {
      const penaltySec = Math.min(60, Math.max(5, recentViolations.length * 5));
      record.lastSubmission = new Date(now);
      record.expiresAt = new Date(now + 10 * 60 * 1000);
      await record.save();

      return {
        allowed: false,
        retryAfterSeconds: penaltySec,
        reason: `Rapid download requests detected. Please wait ${penaltySec} seconds before requesting again.`,
      };
    }
  }

  // Check window burst limit
  if (recentHistory.length >= maxRequests) {
    const oldest = new Date(recentHistory[0]).getTime();
    const waitMs = Math.max(1000, windowMs - (now - oldest));
    const retryAfterSeconds = Math.ceil(waitMs / 1000);

    return {
      allowed: false,
      retryAfterSeconds,
      reason: `Download request rate limit reached (${maxRequests} requests/min). Please try again in ${retryAfterSeconds}s.`,
    };
  }

  // Record valid request
  recentHistory.push(new Date(now));
  record.history = recentHistory;
  record.lastSubmission = new Date(now);
  record.expiresAt = new Date(now + 10 * 60 * 1000);
  await record.save();

  return { allowed: true };
}

/**
 * Checks Range request burst limit to protect media streaming from range scraping loops.
 * 
 * @param {string} clientIp 
 * @returns {Promise<{ allowed: boolean }>}
 */
export async function checkRangeBurstLimit(clientIp = '127.0.0.1') {
  const key = `dl:range:${clientIp}`;
  const now = Date.now();
  const windowMs = 10 * 1000; // 10 seconds

  let record = await RateLimitRecord.findOne({ key });
  if (!record) {
    record = new RateLimitRecord({
      key,
      lastSubmission: new Date(now),
      history: [new Date(now)],
      violations: [],
      expiresAt: new Date(now + 60 * 1000),
    });
    await record.save();
    return { allowed: true };
  }

  const recent = (record.history || []).filter(
    (ts) => now - new Date(ts).getTime() < windowMs
  );

  if (recent.length >= DOWNLOAD_RATE_LIMIT.rangeBurstLimit) {
    return { allowed: false };
  }

  recent.push(new Date(now));
  record.history = recent;
  record.expiresAt = new Date(now + 60 * 1000);
  await record.save();

  return { allowed: true };
}
