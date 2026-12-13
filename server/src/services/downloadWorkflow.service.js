import mongoose from 'mongoose';
import crypto from 'crypto';
import Video from '../models/Video.model.js';
import User from '../models/User.model.js';
import VideoDownload from '../models/VideoDownload.model.js';
import DownloadQuota from '../models/DownloadQuota.model.js';
import RegisteredDevice from '../models/RegisteredDevice.model.js';
import {
  DUPLICATE_PROTECTION_HOURS,
  RESERVATION_EXPIRY_MINUTES,
  RESTRICTED_DOWNLOAD_SOURCES,
} from '../config/downloadEntitlement.config.js';
import {
  getUserDownloadEntitlement,
  getEffectiveUserSubscription,
  atomicReserveQuota,
  atomicReleaseReservation,
  atomicRecordDownloadCompletion,
} from './downloadEntitlement.service.js';
import {
  registerOrTouchDevice,
  generateDownloadSessionToken,
  validateDownloadSession,
  checkDownloadRateLimit,
} from './downloadSecurity.service.js';

/**
 * Extracts a concise browser identifier from a User-Agent string.
 * @param {string} ua 
 * @returns {string}
 */
export function parseBrowser(ua = '') {
  if (!ua || typeof ua !== 'string') return 'Unknown';
  if (/Edg\//i.test(ua)) return 'Microsoft Edge';
  if (/OPR\//i.test(ua) || /Opera/i.test(ua)) return 'Opera';
  if (/Chrome\//i.test(ua) && !/Chromium/i.test(ua)) return 'Google Chrome';
  if (/Firefox\//i.test(ua)) return 'Mozilla Firefox';
  if (/Safari\//i.test(ua) && !/Chrome/i.test(ua)) return 'Apple Safari';
  return 'Other Browser';
}

/**
 * Validates download eligibility and initiates a download request.
 * Atomically reserves quota, checks duplicate protection window, and generates pending download record.
 * 
 * @param {object} params
 * @param {string|mongoose.Types.ObjectId} params.userId
 * @param {string} params.videoId
 * @param {string} [params.clientIp]
 * @param {string} [params.userAgent]
 * @param {string} [params.deviceId]
 * @returns {Promise<object>}
 */
export async function requestVideoDownload({ userId, videoId, clientIp = '', userAgent = '', deviceId = '', deviceName = '' }) {
  if (!videoId || !mongoose.isValidObjectId(videoId)) {
    const error = new Error('Invalid video ID format');
    error.statusCode = 400;
    throw error;
  }

  // 1. Fetch Video and verify existence
  const video = await Video.findById(videoId).lean();
  if (!video) {
    const error = new Error('Video not found');
    error.statusCode = 404;
    throw error;
  }

  // 2. Verify accessibility
  if (video.visibility === 'private' && video.owner?.toString() !== userId.toString()) {
    const error = new Error('This video is private and inaccessible');
    error.statusCode = 403;
    throw error;
  }

  if (video.status !== 'ready' && video.owner?.toString() !== userId.toString()) {
    const error = new Error('Video is not ready or unavailable for download');
    error.statusCode = 404;
    throw error;
  }

  // 3. Verify download eligibility
  const isYouTube =
    RESTRICTED_DOWNLOAD_SOURCES.includes(video.source) ||
    RESTRICTED_DOWNLOAD_SOURCES.includes(video.sourceType) ||
    Boolean(video.youtubeVideoId);

  if (isYouTube) {
    const error = new Error('Videos sourced from YouTube cannot be downloaded directly due to third-party platform terms.');
    error.statusCode = 400;
    throw error;
  }

  if (!video.videoFile?.url) {
    const error = new Error('Video file is missing or not available for download.');
    error.statusCode = 400;
    throw error;
  }

  // 4. Duplicate download protection check
  const duplicateWindowMs = DUPLICATE_PROTECTION_HOURS * 60 * 60 * 1000;
  const duplicateThreshold = new Date(Date.now() - duplicateWindowMs);

  const existingDownload = await VideoDownload.findOne({
    user: userId,
    video: videoId,
    status: { $in: ['completed', 'processing', 'pending'] },
    createdAt: { $gte: duplicateThreshold },
  }).sort({ createdAt: -1 });

  if (existingDownload) {
    // Refresh session token for active duplicate download
    const { sessionToken, sessionExpiresAt } = generateDownloadSessionToken(existingDownload._id, userId);
    existingDownload.sessionToken = sessionToken;
    existingDownload.sessionExpiresAt = sessionExpiresAt;
    await existingDownload.save();

    return {
      isDuplicate: true,
      message: 'Video was already authorized recently. Reusing active download without consuming daily quota.',
      download: existingDownload,
      sessionToken,
      sessionExpiresAt: sessionExpiresAt.toISOString(),
      downloadUrl: `/api/v1/downloads/${existingDownload._id}/file`,
    };
  }

  // 5. Authoritative subscription and quota verification
  const entitlement = await getUserDownloadEntitlement(userId);
  if (!entitlement.hasPermission) {
    const error = new Error(entitlement.reason || 'Daily download quota exceeded.');
    error.statusCode = 403;
    error.entitlement = entitlement;
    throw error;
  }

  // Phase 4: Device Management & Authorization Check
  let boundDeviceId = null;
  if (deviceId && typeof deviceId === 'string') {
    const deviceCheck = await registerOrTouchDevice({
      userId,
      deviceId,
      deviceName,
      userAgent,
      ip: clientIp,
    });

    if (!deviceCheck.isAllowed) {
      const error = new Error(deviceCheck.reason || 'Device not authorized for downloads');
      error.statusCode = 403;
      throw error;
    }

    if (deviceCheck.device) {
      boundDeviceId = deviceCheck.device._id;
    }
  }

  // 6. Atomically reserve quota
  const reserveRes = await atomicReserveQuota(userId);
  if (!reserveRes.success) {
    const error = new Error(reserveRes.error || 'Failed to reserve daily download quota.');
    error.statusCode = 403;
    throw error;
  }

  // Phase 4: Anti-Abuse Rate Limit Check
  try {
    const rateLimitCheck = await checkDownloadRateLimit({ userId, clientIp });
    if (!rateLimitCheck.allowed) {
      const error = new Error(rateLimitCheck.reason || 'Download request rate limit exceeded');
      error.statusCode = 429;
      error.retryAfter = rateLimitCheck.retryAfterSeconds;
      throw error;
    }
  } catch (rateLimitErr) {
    // Release reserved quota if rate limit failed
    await atomicReleaseReservation(userId);
    throw rateLimitErr;
  }

  // 7. Create pending VideoDownload record with short-lived session token
  const requestId = `dl_${crypto.randomUUID()}`;
  const browser = parseBrowser(userAgent);
  const tempDownloadId = new mongoose.Types.ObjectId();
  const { sessionToken, sessionExpiresAt } = generateDownloadSessionToken(tempDownloadId, userId);

  try {
    const download = await VideoDownload.create({
      _id: tempDownloadId,
      user: userId,
      video: videoId,
      subscriptionPlan: entitlement.plan,
      downloadTimestamp: new Date(),
      status: 'pending',
      fileSize: video.videoFile?.duration ? 0 : 0,
      ipAddress: clientIp,
      userAgent,
      deviceInfo: { deviceId: deviceId || 'browser' },
      browser,
      quotaDate: entitlement.quotaDate,
      requestId,
      sessionToken,
      sessionExpiresAt,
      registeredDevice: boundDeviceId,
    });

    return {
      isDuplicate: false,
      message: 'Download request authorized successfully',
      download,
      sessionToken,
      sessionExpiresAt: sessionExpiresAt.toISOString(),
      downloadUrl: `/api/v1/downloads/${download._id}/file`,
      entitlement,
    };
  } catch (err) {
    // Release reserved quota if download record creation failed
    await atomicReleaseReservation(userId);
    throw err;
  }
}

/**
 * Retrieves the status of a specific download record with role-based redaction of sensitive info.
 * 
 * @param {object} params
 * @param {string} params.downloadId
 * @param {object} params.user
 * @returns {Promise<object>}
 */
export async function getDownloadStatus({ downloadId, user }) {
  if (!downloadId || !mongoose.isValidObjectId(downloadId)) {
    const error = new Error('Invalid download ID format');
    error.statusCode = 400;
    throw error;
  }

  const download = await VideoDownload.findById(downloadId).lean();
  if (!download) {
    const error = new Error('Download record not found');
    error.statusCode = 404;
    throw error;
  }

  // Authorization check: only owner or admin
  const isOwner = download.user.toString() === user._id.toString();
  const isAdmin = user.role === 'admin';
  if (!isOwner && !isAdmin) {
    const error = new Error('You do not have permission to view this download record');
    error.statusCode = 403;
    throw error;
  }

  const result = {
    downloadId: download._id,
    videoId: download.video,
    status: download.status,
    subscriptionPlan: download.subscriptionPlan,
    fileSize: download.fileSize,
    createdAt: download.createdAt,
    completedAt: download.completedAt,
    failureReason: download.failureReason,
    quotaDate: download.quotaDate,
    requestId: download.requestId,
  };

  // Only expose sensitive client network/device information to authorized admins
  if (isAdmin) {
    result.ipAddress = download.ipAddress;
    result.userAgent = download.userAgent;
    result.deviceInfo = download.deviceInfo;
    result.browser = download.browser;
  }

  return result;
}

/**
 * Revalidates ownership, subscription, and video status before delivering the video file.
 * Transitions pending downloads to processing state.
 * 
 * @param {object} params
 * @param {string} params.downloadId
 * @param {object} params.user
 * @returns {Promise<{ download: object, video: object }>}
 */
export async function prepareFileDownload({ downloadId, user, token, clientIp }) {
  if (!downloadId || !mongoose.isValidObjectId(downloadId)) {
    const error = new Error('Invalid download ID format');
    error.statusCode = 400;
    throw error;
  }

  let download = await VideoDownload.findById(downloadId);
  if (!download) {
    const error = new Error('Download record not found');
    error.statusCode = 404;
    throw error;
  }

  // Ownership check
  const isOwner = download.user.toString() === user._id.toString();
  const isAdmin = user.role === 'admin';
  if (!isOwner && !isAdmin) {
    const error = new Error('You do not have permission to access this file');
    error.statusCode = 403;
    throw error;
  }

  // Phase 4: Session Authorization & Bound Device Validation
  const sessionCheck = await validateDownloadSession({ download, token, user });
  if (!sessionCheck.valid) {
    const error = new Error(sessionCheck.reason || 'Download session unauthorized');
    error.statusCode = 401;
    throw error;
  }

  // Check state validity
  if (download.status === 'cancelled' || download.status === 'failed') {
    const error = new Error(`Cannot download file: record is ${download.status}`);
    error.statusCode = 410;
    throw error;
  }

  // Revalidate current subscription entitlement:
  // If paid subscription expired after request creation, ensure user is within Free daily limit
  const currentSub = await getEffectiveUserSubscription(user._id);
  if (download.subscriptionPlan !== 'free' && currentSub.plan === 'free') {
    const currentQuota = await DownloadQuota.findOne({
      user: user._id,
      quotaDate: download.quotaDate,
    });
    if (currentQuota && (currentQuota.usedCount || 0) >= 1) {
      const error = new Error('Your paid subscription has expired and your Free daily download limit is reached. Please renew to download.');
      error.statusCode = 403;
      throw error;
    }
  }

  // Revalidate Video
  const video = await Video.findById(download.video).lean();
  if (!video) {
    download.status = 'failed';
    download.failureReason = 'Video is no longer available';
    await download.save();
    const error = new Error('Video no longer exists');
    error.statusCode = 404;
    throw error;
  }

  if (video.visibility === 'private' && video.owner?.toString() !== user._id.toString() && !isAdmin) {
    const error = new Error('This video is private');
    error.statusCode = 403;
    throw error;
  }

  if (!video.videoFile?.url) {
    const error = new Error('Video file missing');
    error.statusCode = 404;
    throw error;
  }

  // Transition pending -> processing
  if (download.status === 'pending') {
    download.status = 'processing';
    await download.save();
  }

  return { download, video };
}

/**
 * Merges a new interval [start, end] into a sorted list of disjoint intervals.
 * @param {Array<{start: number, end: number}>} existingRanges
 * @param {number} newStart
 * @param {number} newEnd
 * @returns {Array<{start: number, end: number}>}
 */
export function mergeByteRanges(existingRanges = [], newStart, newEnd) {
  if (typeof newStart !== 'number' || typeof newEnd !== 'number' || newStart > newEnd) {
    return existingRanges || [];
  }

  const all = [...(existingRanges || []), { start: newStart, end: newEnd }].sort(
    (a, b) => a.start - b.start
  );

  const merged = [];
  for (const interval of all) {
    if (merged.length === 0) {
      merged.push({ start: interval.start, end: interval.end });
      continue;
    }
    const last = merged[merged.length - 1];
    // Overlapping or adjacent
    if (interval.start <= last.end + 1) {
      last.end = Math.max(last.end, interval.end);
    } else {
      merged.push({ start: interval.start, end: interval.end });
    }
  }
  return merged;
}

/**
 * Calculates the total unique bytes covered and whether the full file [0, expectedTotalBytes - 1] is covered.
 * @param {Array<{start: number, end: number}>} ranges
 * @param {number} expectedTotalBytes
 * @returns {{ uniqueBytes: number, isFullyCovered: boolean }}
 */
export function evaluateByteCoverage(ranges = [], expectedTotalBytes = 0) {
  if (!expectedTotalBytes || expectedTotalBytes <= 0) {
    return { uniqueBytes: 0, isFullyCovered: false };
  }

  const merged = [];
  const sorted = [...(ranges || [])].sort((a, b) => a.start - b.start);
  for (const interval of sorted) {
    if (merged.length === 0) {
      merged.push({ start: interval.start, end: interval.end });
      continue;
    }
    const last = merged[merged.length - 1];
    if (interval.start <= last.end + 1) {
      last.end = Math.max(last.end, interval.end);
    } else {
      merged.push({ start: interval.start, end: interval.end });
    }
  }

  let uniqueBytes = 0;
  for (const r of merged) {
    const s = Math.max(0, r.start);
    const e = Math.min(expectedTotalBytes - 1, r.end);
    if (e >= s) {
      uniqueBytes += (e - s + 1);
    }
  }

  const isFullyCovered =
    merged.length === 1 &&
    merged[0].start === 0 &&
    merged[0].end >= expectedTotalBytes - 1;

  return { uniqueBytes, isFullyCovered };
}

/**
 * Records a delivered byte range or full stream for a download session.
 * Merges ranges atomically without double-counting duplicate or overlapping bytes.
 * 
 * @param {object} params
 * @param {string|mongoose.Types.ObjectId} params.downloadId
 * @param {number} [params.start]
 * @param {number} [params.end]
 * @param {number} params.totalSize
 * @param {boolean} [params.isFull=false]
 * @returns {Promise<object>} updated download document
 */
export async function recordDeliveredRange({ downloadId, start, end, totalSize, isFull = false }) {
  let download = await VideoDownload.findById(downloadId);
  if (!download) return null;

  const currentRanges = download.deliveredRanges || [];
  let updatedRanges = currentRanges;
  let fullDelivered = download.isFullStreamDelivered || isFull;

  if (isFull) {
    updatedRanges = [{ start: 0, end: totalSize - 1 }];
    fullDelivered = true;
  } else if (typeof start === 'number' && typeof end === 'number' && end >= start) {
    updatedRanges = mergeByteRanges(currentRanges, start, end);
    const coverage = evaluateByteCoverage(updatedRanges, totalSize);
    if (coverage.isFullyCovered) {
      fullDelivered = true;
    }
  }

  const coverage = evaluateByteCoverage(updatedRanges, totalSize);

  return await VideoDownload.findByIdAndUpdate(
    downloadId,
    {
      $set: {
        expectedTotalBytes: totalSize,
        deliveredRanges: updatedRanges,
        isFullStreamDelivered: fullDelivered,
        bytesTransferred: coverage.uniqueBytes,
        lastStreamingActivityAt: new Date(),
      },
    },
    { returnDocument: 'after' }
  );
}

/**
 * Idempotently records successful download completion and commits reserved quota to used count.
 * 
 * @param {object} params
 * @param {string} params.downloadId
 * @param {object} params.user
 * @param {number} [params.fileSize=0]
 * @returns {Promise<object>}
 */
export async function completeVideoDownload({ downloadId, user, fileSize = 0, token }) {
  if (!downloadId || !mongoose.isValidObjectId(downloadId)) {
    const error = new Error('Invalid download ID format');
    error.statusCode = 400;
    throw error;
  }

  let download = await VideoDownload.findById(downloadId);
  if (!download) {
    const error = new Error('Download record not found');
    error.statusCode = 404;
    throw error;
  }

  const isOwner = download.user.toString() === user._id.toString();
  const isAdmin = user.role === 'admin';
  if (!isOwner && !isAdmin) {
    const error = new Error('You do not have permission to modify this download');
    error.statusCode = 403;
    throw error;
  }

  // Idempotency: if already completed, return existing without double-deduction
  if (download.status === 'completed') {
    return {
      success: true,
      message: 'Download was already completed',
      download,
    };
  }

  if (download.status === 'cancelled' || download.status === 'failed') {
    const error = new Error(`Cannot complete a ${download.status} download`);
    error.statusCode = 400;
    throw error;
  }

  // Phase 5 Audit: Verify session validity and token match
  if (download.sessionExpiresAt && new Date(download.sessionExpiresAt).getTime() < Date.now()) {
    const error = new Error('Download session has expired. Cannot complete an expired download session.');
    error.statusCode = 401;
    throw error;
  }

  if (token && download.sessionToken && download.sessionToken !== token) {
    const error = new Error('Invalid download session token for completion');
    error.statusCode = 401;
    throw error;
  }

  // Phase 5 Audit: Verify bound registered device is active
  if (download.registeredDevice) {
    const boundDevice = await RegisteredDevice.findById(download.registeredDevice);
    if (boundDevice && !boundDevice.isActive) {
      const error = new Error('Cannot complete download: associated registered device was revoked');
      error.statusCode = 403;
      throw error;
    }
  }

  // Server-Side Delivery Verification:
  // Must verify that expected video content was actually delivered to the client.
  // Never trust client-provided fileSize or claim of completion.
  if (!download.expectedTotalBytes || download.expectedTotalBytes <= 0) {
    const error = new Error('Cannot complete download: No file content was transferred from the server. File streaming must occur before completion.');
    error.statusCode = 400;
    throw error;
  }

  let coverage = evaluateByteCoverage(download.deliveredRanges, download.expectedTotalBytes);
  let isDelivered = download.isFullStreamDelivered || coverage.isFullyCovered;

  // If not yet marked as delivered, but streaming activity was active within the last 5 seconds,
  // re-check after a brief pause in case an in-flight res.on('finish') write to MongoDB Atlas is settling:
  if (
    !isDelivered &&
    download.lastStreamingActivityAt &&
    Date.now() - new Date(download.lastStreamingActivityAt).getTime() < 5000
  ) {
    await new Promise((resolve) => setTimeout(resolve, 350));
    const fresh = await VideoDownload.findById(downloadId);
    if (fresh) {
      download = fresh;
      coverage = evaluateByteCoverage(download.deliveredRanges, download.expectedTotalBytes);
      isDelivered = download.isFullStreamDelivered || coverage.isFullyCovered;
    }
  }

  if (!isDelivered) {
    const uniqueDelivered = coverage.uniqueBytes || 0;
    const error = new Error(
      `Cannot complete download: Incomplete file delivery. Only ${uniqueDelivered} of ${download.expectedTotalBytes} bytes transferred. All file content must be delivered before completion.`
    );
    error.statusCode = 400;
    throw error;
  }

  // Use authoritative server-verified file size
  const serverVerifiedFileSize = download.expectedTotalBytes;

  // Atomic state transition
  const updated = await VideoDownload.findOneAndUpdate(
    { _id: downloadId, status: { $in: ['pending', 'processing'] } },
    {
      $set: {
        status: 'completed',
        completedAt: new Date(),
        sessionExpiresAt: new Date(0), // Invalidate session token upon completion to prevent token replay
        fileSize: serverVerifiedFileSize,
      },
    },
    { returnDocument: 'after' }
  );

  if (updated) {
    // Commit reservation to used count
    await atomicRecordDownloadCompletion(download.user, download.createdAt);
    return {
      success: true,
      message: 'Download marked as completed successfully',
      download: updated,
    };
  }

  const latest = await VideoDownload.findById(downloadId);
  return {
    success: true,
    message: 'Download completed',
    download: latest,
  };
}

/**
 * Idempotently cancels a pending or processing download and safely releases the reserved quota.
 * 
 * @param {object} params
 * @param {string} params.downloadId
 * @param {object} params.user
 * @param {string} [params.reason='Cancelled by user']
 * @returns {Promise<object>}
 */
export async function cancelVideoDownload({ downloadId, user, reason = 'Cancelled by user' }) {
  if (!downloadId || !mongoose.isValidObjectId(downloadId)) {
    const error = new Error('Invalid download ID format');
    error.statusCode = 400;
    throw error;
  }

  let download = await VideoDownload.findById(downloadId);
  if (!download) {
    const error = new Error('Download record not found');
    error.statusCode = 404;
    throw error;
  }

  const isOwner = download.user.toString() === user._id.toString();
  const isAdmin = user.role === 'admin';
  if (!isOwner && !isAdmin) {
    const error = new Error('You do not have permission to cancel this download');
    error.statusCode = 403;
    throw error;
  }

  // Idempotent cancellation check
  if (download.status === 'cancelled') {
    return {
      success: true,
      message: 'Download was already cancelled',
      download,
    };
  }

  if (download.status === 'completed') {
    const error = new Error('Cannot cancel an already completed download');
    error.statusCode = 400;
    throw error;
  }

  // Atomic state transition
  const updated = await VideoDownload.findOneAndUpdate(
    { _id: downloadId, status: { $in: ['pending', 'processing'] } },
    {
      $set: {
        status: 'cancelled',
        failureReason: reason,
        sessionExpiresAt: new Date(0), // Invalidate session token upon cancellation to prevent token replay
      },
    },
    { returnDocument: 'after' }
  );

  if (updated) {
    // Release the reserved quota slot
    await atomicReleaseReservation(download.user, download.createdAt);
    return {
      success: true,
      message: 'Download cancelled and reserved quota released successfully',
      download: updated,
    };
  }

  const latest = await VideoDownload.findById(downloadId);
  return {
    success: true,
    message: 'Download cancelled',
    download: latest,
  };
}

/**
 * Marks a download as failed and releases quota reservation.
 * 
 * @param {object} params
 * @param {string} params.downloadId
 * @param {string} params.reason
 * @returns {Promise<object>}
 */
export async function failVideoDownload({ downloadId, reason = 'Download failed' }) {
  const updated = await VideoDownload.findOneAndUpdate(
    { _id: downloadId, status: { $in: ['pending', 'processing'] } },
    {
      $set: {
        status: 'failed',
        failureReason: reason,
      },
    },
    { returnDocument: 'after' }
  );

  if (updated) {
    await atomicReleaseReservation(updated.user, updated.createdAt);
  }

  return updated;
}

/**
 * Finds abandoned pending or processing download reservations and safely releases quota.
 * Uses atomic conditional state transitions to prevent multi-worker concurrency double-releases.
 * Only reclaims downloads whose streaming activity (or creation) exceeds maxAgeMinutes.
 * 
 * @param {number} [maxAgeMinutes=RESERVATION_EXPIRY_MINUTES]
 * @returns {Promise<number>} number of recovered records
 */
export async function cleanupAbandonedDownloads(maxAgeMinutes = RESERVATION_EXPIRY_MINUTES) {
  const expiryThreshold = new Date(Date.now() - maxAgeMinutes * 60 * 1000);

  const abandonedRecords = await VideoDownload.find({
    status: { $in: ['pending', 'processing'] },
    createdAt: { $lt: expiryThreshold },
    $or: [
      { lastStreamingActivityAt: { $exists: false } },
      { lastStreamingActivityAt: null },
      { lastStreamingActivityAt: { $lt: expiryThreshold } },
    ],
  });

  let recoveredCount = 0;
  for (const record of abandonedRecords) {
    // Atomic conditional update to eliminate multi-worker double-release race condition
    const updated = await VideoDownload.findOneAndUpdate(
      {
        _id: record._id,
        status: { $in: ['pending', 'processing'] },
      },
      {
        $set: {
          status: 'interrupted',
          failureReason: 'Download reservation timed out / abandoned',
          sessionExpiresAt: new Date(0),
        },
      },
      { returnDocument: 'after' }
    );

    if (updated) {
      await atomicReleaseReservation(updated.user, updated.createdAt);
      recoveredCount++;
    }
  }

  return recoveredCount;
}

/**
 * Retrieves paginated, filtered download history for the authenticated user.
 * Safely populates video and creator metadata without leaking sensitive client or storage info.
 * 
 * @param {object} params
 * @param {object} params.user - Authenticated user { _id, role }
 * @param {number} [params.page=1]
 * @param {number} [params.limit=20]
 * @param {string} [params.status='all']
 * @param {string} [params.search='']
 * @param {string} [params.startDate]
 * @param {string} [params.endDate]
 * @param {string} [params.targetUserId] - Admin only filter
 * @returns {Promise<{ downloads: object[], pagination: object }>}
 */
export async function getUserDownloadHistory({
  user,
  page = 1,
  limit = 20,
  status = 'all',
  search = '',
  startDate,
  endDate,
  targetUserId,
}) {
  const pageNum = Math.max(1, parseInt(page, 10) || 1);
  const limitNum = Math.min(50, Math.max(1, parseInt(limit, 10) || 20));
  const skip = (pageNum - 1) * limitNum;

  // Determine user filter
  let userFilter = user._id;
  if (user.role === 'admin' && targetUserId && mongoose.isValidObjectId(targetUserId)) {
    userFilter = targetUserId;
  }

  const query = { user: userFilter };

  // Status filter
  const validStatuses = ['pending', 'processing', 'completed', 'failed', 'interrupted', 'cancelled'];
  if (status && status !== 'all' && validStatuses.includes(status.toLowerCase())) {
    query.status = status.toLowerCase();
  }

  // Date range filter
  if (startDate || endDate) {
    query.createdAt = {};
    if (startDate) {
      const parsedStart = new Date(startDate);
      if (!isNaN(parsedStart.getTime())) {
        query.createdAt.$gte = parsedStart;
      }
    }
    if (endDate) {
      const parsedEnd = new Date(endDate);
      if (!isNaN(parsedEnd.getTime())) {
        query.createdAt.$lte = parsedEnd;
      }
    }
    if (Object.keys(query.createdAt).length === 0) {
      delete query.createdAt;
    }
  }

  // Video title search filter
  if (search && typeof search === 'string' && search.trim()) {
    const matchingVideos = await Video.find({
      title: { $regex: search.trim(), $options: 'i' },
    }).select('_id').lean();

    const matchedIds = matchingVideos.map((v) => v._id);
    query.video = { $in: matchedIds };
  }

  const [records, total] = await Promise.all([
    VideoDownload.find(query)
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limitNum)
      .populate({
        path: 'video',
        select: 'title description thumbnail duration views category type source sourceType owner youtubeChannel',
        populate: {
          path: 'owner',
          select: 'username displayName avatar',
        },
      })
      .lean(),
    VideoDownload.countDocuments(query),
  ]);

  // Sanitize documents to ensure no sensitive internal or network metadata is exposed
  const sanitizedDownloads = records.map((doc) => {
    const video = doc.video;
    let creatorName = 'StreamVibe Creator';
    let creatorAvatar = null;
    let creatorUsername = '';

    if (video) {
      if (video.source === 'youtube' && video.youtubeChannel?.channelTitle) {
        creatorName = video.youtubeChannel.channelTitle;
      } else if (video.owner) {
        creatorName = video.owner.displayName || video.owner.username || 'StreamVibe Creator';
        creatorAvatar = video.owner.avatar?.url || video.owner.avatar || null;
        creatorUsername = video.owner.username || '';
      }
    }

    return {
      _id: doc._id,
      downloadId: doc._id,
      video: video
        ? {
            _id: video._id,
            title: video.title,
            description: video.description || '',
            thumbnail: video.thumbnail?.url || video.thumbnail || '',
            duration: video.duration || 0,
            views: video.views || 0,
            category: video.category || 'Other',
            type: video.type || 'video',
            source: video.source || 'cloudinary',
            creator: creatorName,
            creatorUsername,
            creatorAvatar,
          }
        : null,
      subscriptionPlan: doc.subscriptionPlan,
      status: doc.status,
      fileSize: doc.fileSize || 0,
      quotaDate: doc.quotaDate,
      requestId: doc.requestId,
      createdAt: doc.createdAt,
      completedAt: doc.completedAt,
      failureReason: doc.failureReason,
      downloadUrl: `/api/v1/downloads/${doc._id}/file`,
    };
  });

  const totalPages = Math.ceil(total / limitNum) || 1;

  return {
    downloads: sanitizedDownloads,
    pagination: {
      total,
      page: pageNum,
      limit: limitNum,
      totalPages,
      hasNext: pageNum < totalPages,
      hasPrev: pageNum > 1,
    },
  };
}
