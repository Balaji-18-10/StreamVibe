import http from 'http';
import https from 'https';
import fs from 'fs';
import { URL } from 'url';
import VideoDownload from '../models/VideoDownload.model.js';
import { asyncHandler, sendSuccess } from '../utils/apiHelpers.js';
import {
  getUserDownloadQuota,
  getUserDownloadEntitlement,
} from '../services/downloadEntitlement.service.js';
import {
  requestVideoDownload,
  getDownloadStatus,
  prepareFileDownload,
  completeVideoDownload,
  cancelVideoDownload,
  getUserDownloadHistory,
  recordDeliveredRange,
} from '../services/downloadWorkflow.service.js';
import {
  getUserDevices,
  revokeDevice,
  checkRangeBurstLimit,
} from '../services/downloadSecurity.service.js';

/**
 * GET /api/v1/downloads/quota
 * Returns authenticated user's current daily download quota.
 */
export const getDownloadQuota = asyncHandler(async (req, res) => {
  const quotaData = await getUserDownloadQuota(req.user._id);
  return sendSuccess(res, quotaData, 'Download quota retrieved successfully');
});

/**
 * GET /api/v1/downloads/entitlement
 * Returns user's download permission, remaining quota, and reset time.
 */
export const getDownloadEntitlement = asyncHandler(async (req, res) => {
  const entitlementData = await getUserDownloadEntitlement(req.user._id);
  return sendSuccess(res, entitlementData, 'Download entitlement retrieved successfully');
});

/**
 * GET /api/v1/downloads/history
 * Returns paginated and filtered download history for the authenticated user.
 */
export const getHistory = asyncHandler(async (req, res) => {
  const { page, limit, status, search, startDate, endDate, userId } = req.query;
  const result = await getUserDownloadHistory({
    user: req.user,
    page,
    limit,
    status,
    search,
    startDate,
    endDate,
    targetUserId: userId,
  });
  return sendSuccess(res, result, 'Download history retrieved successfully');
});

/**
 * GET /api/v1/downloads/devices
 * Returns registered devices for authenticated user (or target user for admin).
 */
export const getDevices = asyncHandler(async (req, res) => {
  const devices = await getUserDevices({
    user: req.user,
    targetUserId: req.query.userId,
  });
  return sendSuccess(res, devices, 'Registered devices retrieved successfully');
});

/**
 * DELETE /api/v1/downloads/devices/:deviceId
 * POST /api/v1/downloads/devices/:deviceId/revoke
 * Revokes a registered device and cancels its active in-flight downloads.
 */
export const revokeDeviceHandler = asyncHandler(async (req, res) => {
  const result = await revokeDevice({
    user: req.user,
    deviceId: req.params.deviceId,
  });
  return sendSuccess(res, result.device, 'Registered device revoked successfully');
});

/**
 * POST /api/v1/downloads/request
 * Authenticates user, verifies video accessibility, subscription and quota,
 * checks duplicate protection, reserves quota atomically, and returns download authorization.
 */
export const requestDownload = asyncHandler(async (req, res) => {
  const { videoId, deviceId, deviceName } = req.body || {};
  let clientIp = (req.headers['x-forwarded-for'] || req.ip || req.socket?.remoteAddress || '127.0.0.1')
    .toString()
    .replace(/^::ffff:/, '')
    .trim();
  if (clientIp === '::1') clientIp = '127.0.0.1';
  const userAgent = req.headers['x-user-agent'] || req.headers['user-agent'] || '';

  try {
    const result = await requestVideoDownload({
      userId: req.user._id,
      videoId,
      clientIp,
      userAgent,
      deviceId,
      deviceName,
    });

    const statusCode = result.isDuplicate ? 200 : 201;
    return res.status(statusCode).json({
      success: true,
      message: result.message,
      data: {
        downloadId: result.download._id,
        requestId: result.download.requestId,
        status: result.download.status,
        subscriptionPlan: result.download.subscriptionPlan,
        sessionToken: result.sessionToken,
        sessionExpiresAt: result.sessionExpiresAt,
        downloadUrl: result.downloadUrl,
        isDuplicate: result.isDuplicate,
        quotaDate: result.download.quotaDate,
        createdAt: result.download.createdAt,
      },
    });
  } catch (err) {
    const status = err.statusCode || 500;
    return res.status(status).json({
      success: false,
      message: err.message || 'Failed to authorize download request',
      ...(err.entitlement ? { entitlement: err.entitlement } : {}),
      ...(err.retryAfter ? { retryAfter: err.retryAfter } : {}),
    });
  }
});

/**
 * GET /api/v1/downloads/:downloadId/status
 * Returns current status of download record for owner or admin.
 */
export const getStatus = asyncHandler(async (req, res) => {
  try {
    const statusData = await getDownloadStatus({
      downloadId: req.params.downloadId,
      user: req.user,
    });
    return sendSuccess(res, statusData, 'Download status retrieved successfully');
  } catch (err) {
    const status = err.statusCode || 500;
    return res.status(status).json({
      success: false,
      message: err.message || 'Failed to retrieve download status',
    });
  }
});

/**
 * GET /api/v1/downloads/:downloadId/file
 * Revalidates user auth, download record ownership, current subscription,
 * session token authorization, and delivers the video file securely without leaking storage credentials.
 * Supports HTTP Range requests where compatible.
 */
export const downloadVideoFile = asyncHandler(async (req, res) => {
  // Session token extraction: ONLY via secure request headers
  // 1. Dedicated secure headers (prevents URL history, referrer, proxy, and server access log leakage)
  let token = req.headers['x-download-token'] || req.headers['x-session-token'] || req.downloadSessionToken;

  // 2. Authorization header schemes: DownloadToken <token> or Bearer dl_sec_<token>
  if (!token && req.headers.authorization) {
    const authVal = req.headers.authorization.trim();
    if (authVal.startsWith('DownloadToken ')) {
      token = authVal.slice(14).trim();
    } else if (authVal.startsWith('Bearer dl_sec_')) {
      token = authVal.slice(7).trim();
    }
  }

  // Reject download tokens in URL query strings — tokens MUST NOT be transported via URLs
  if (req.query?.token) {
    return res.status(401).json({
      success: false,
      message: 'Download tokens in URL query strings are rejected for security. Use X-Download-Token or Authorization headers.',
    });
  }

  let clientIp = (req.headers['x-forwarded-for'] || req.ip || req.socket?.remoteAddress || '127.0.0.1')
    .toString()
    .replace(/^::ffff:/, '')
    .trim();
  if (clientIp === '::1') clientIp = '127.0.0.1';

  let prep;
  try {
    prep = await prepareFileDownload({
      downloadId: req.params.downloadId,
      user: req.user,
      token,
      clientIp,
    });
  } catch (err) {
    const status = err.statusCode || 500;
    return res.status(status).json({
      success: false,
      message: err.message || 'File download authorization failed',
    });
  }

  // Phase 4: Protect range requests from rapid burst loops
  if (req.headers.range) {
    const rangeCheck = await checkRangeBurstLimit(clientIp);
    if (!rangeCheck.allowed) {
      return res.status(429).json({
        success: false,
        message: 'Range request burst limit exceeded. Please wait a few seconds.',
      });
    }
  }

  const { download, video } = prep;
  const videoUrl = video.videoFile?.url;

  if (!videoUrl) {
    return res.status(404).json({ success: false, message: 'Video file URL is missing' });
  }

  // Sanitize filename for Content-Disposition header
  const rawTitle = video.title || 'streamvibe_video';
  const cleanTitle = rawTitle.replace(/[^a-zA-Z0-9_\-\. ]/g, '').trim().replace(/\s+/g, '_') || 'video';
  const format = video.videoFile?.format || 'mp4';
  const filename = `${cleanTitle}.${format}`;

  // 1. Handle local file paths (used in test fixtures or local storage)
  if (!videoUrl.startsWith('http://') && !videoUrl.startsWith('https://')) {
    if (!fs.existsSync(videoUrl)) {
      return res.status(404).json({ success: false, message: 'Local video file not found' });
    }

    try {
      const stat = fs.statSync(videoUrl);
      const totalSize = stat.size;
      const range = req.headers.range;

      // Update in-flight activity timestamp and expected size immediately
      await VideoDownload.findByIdAndUpdate(download._id, {
        $set: { expectedTotalBytes: totalSize, lastStreamingActivityAt: new Date() },
        $inc: range ? { rangeRequestsCount: 1 } : {},
      }).catch(() => {});

      if (range) {
        const parts = range.replace(/bytes=/, '').split('-');
        const start = parseInt(parts[0], 10);
        const end = parts[1] ? parseInt(parts[1], 10) : totalSize - 1;

        if (start >= totalSize || end >= totalSize || start > end) {
          res.setHeader('Content-Range', `bytes */${totalSize}`);
          return res.status(416).json({ success: false, message: 'Requested range not satisfiable' });
        }

        const chunksize = end - start + 1;
        const fileStream = fs.createReadStream(videoUrl, { start, end });
        let chunkBytesDelivered = 0;

        fileStream.on('data', (chunk) => {
          chunkBytesDelivered += chunk.length;
        });

        fileStream.on('error', (err) => {
          console.error('Local video range stream error:', err.message);
          if (!res.headersSent) {
            res.status(500).json({ success: false, message: 'Error streaming video file' });
          }
        });

        req.on('close', () => {
          if (!res.writableEnded && !fileStream.destroyed) {
            fileStream.destroy();
          }
        });

        let isRangeRecorded = false;
        const commitRangeDelivery = async () => {
          if (!isRangeRecorded && chunkBytesDelivered > 0) {
            isRangeRecorded = true;
            await recordDeliveredRange({
              downloadId: download._id,
              start,
              end: start + chunkBytesDelivered - 1,
              totalSize,
              isFull: false,
            }).catch(() => {});
          }
        };

        fileStream.on('end', commitRangeDelivery);
        res.on('finish', commitRangeDelivery);

        res.writeHead(206, {
          'Content-Range': `bytes ${start}-${end}/${totalSize}`,
          'Accept-Ranges': 'bytes',
          'Content-Length': chunksize,
          'Content-Type': 'video/mp4',
          'Content-Disposition': `attachment; filename="${filename}"`,
        });

        fileStream.pipe(res);
        return;
      }

      // No range header: stream full file
      const fullFileStream = fs.createReadStream(videoUrl);
      let fullBytesDelivered = 0;

      fullFileStream.on('data', (chunk) => {
        fullBytesDelivered += chunk.length;
      });

      fullFileStream.on('error', (err) => {
        console.error('Local video full stream error:', err.message);
        if (!res.headersSent) {
          res.status(500).json({ success: false, message: 'Error streaming video file' });
        }
      });

      req.on('close', () => {
        if (!res.writableEnded && !fullFileStream.destroyed) {
          fullFileStream.destroy();
        }
      });

      let isFullRecorded = false;
      const commitFullDelivery = async () => {
        if (!isFullRecorded && fullBytesDelivered >= totalSize) {
          isFullRecorded = true;
          await recordDeliveredRange({
            downloadId: download._id,
            totalSize,
            isFull: true,
          }).catch(() => {});
        }
      };

      fullFileStream.on('end', commitFullDelivery);
      res.on('finish', commitFullDelivery);

      res.writeHead(200, {
        'Content-Length': totalSize,
        'Content-Type': 'video/mp4',
        'Accept-Ranges': 'bytes',
        'Content-Disposition': `attachment; filename="${filename}"`,
      });

      fullFileStream.pipe(res);
      return;
    } catch (err) {
      console.error('Local video stream error:', err);
      return res.status(500).json({ success: false, message: 'Error streaming video file' });
    }
  }

  // 2. Handle remote Cloudinary or HTTP/HTTPS URLs
  try {
    const parsedUrl = new URL(videoUrl);
    const clientModule = parsedUrl.protocol === 'https:' ? https : http;

    const upstreamHeaders = {};
    if (req.headers.range) {
      upstreamHeaders.range = req.headers.range;
    }

    const upstreamReq = clientModule.get(
      videoUrl,
      { headers: upstreamHeaders },
      (upstreamRes) => {
        const statusCode = upstreamRes.statusCode || 200;

        if (statusCode >= 400) {
          return res.status(502).json({
            success: false,
            message: 'Upstream media storage error',
          });
        }

        let totalSize = 0;
        let rangeStart = 0;
        let rangeEnd = 0;
        let isRange = false;

        if (upstreamRes.headers['content-range']) {
          isRange = true;
          const match = upstreamRes.headers['content-range'].match(/bytes\s+(\d+)-(\d+)\/(\d+)/i);
          if (match) {
            rangeStart = parseInt(match[1], 10);
            rangeEnd = parseInt(match[2], 10);
            totalSize = parseInt(match[3], 10);
          }
        } else if (upstreamRes.headers['content-length']) {
          totalSize = parseInt(upstreamRes.headers['content-length'], 10);
        }

        if (totalSize > 0) {
          VideoDownload.findByIdAndUpdate(download._id, {
            $set: { expectedTotalBytes: totalSize, lastStreamingActivityAt: new Date() },
            $inc: isRange ? { rangeRequestsCount: 1 } : {},
          }).catch(() => {});
        }

        let remoteBytesDelivered = 0;
        upstreamRes.on('data', (chunk) => {
          remoteBytesDelivered += chunk.length;
        });

        res.on('finish', async () => {
          if (totalSize > 0 && remoteBytesDelivered > 0) {
            if (isRange) {
              await recordDeliveredRange({
                downloadId: download._id,
                start: rangeStart,
                end: rangeStart + remoteBytesDelivered - 1,
                totalSize,
                isFull: false,
              }).catch(() => {});
            } else if (remoteBytesDelivered >= totalSize) {
              await recordDeliveredRange({
                downloadId: download._id,
                totalSize,
                isFull: true,
              }).catch(() => {});
            }
          }
        });

        // Set attachment headers without leaking internal storage credentials
        res.setHeader('Content-Type', upstreamRes.headers['content-type'] || 'video/mp4');
        res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
        res.setHeader('Accept-Ranges', 'bytes');

        if (upstreamRes.headers['content-range']) {
          res.setHeader('Content-Range', upstreamRes.headers['content-range']);
        }
        if (upstreamRes.headers['content-length']) {
          res.setHeader('Content-Length', upstreamRes.headers['content-length']);
        }

        res.status(statusCode);
        upstreamRes.pipe(res);
      }
    );

    upstreamReq.on('error', (err) => {
      console.error('Upstream video download stream error:', err.message);
      if (!res.headersSent) {
        return res.status(502).json({ success: false, message: 'Media storage is currently unreachable' });
      }
    });

    req.on('aborted', () => {
      upstreamReq.destroy();
    });

    req.on('close', () => {
      if (!res.writableEnded && !upstreamReq.destroyed) {
        upstreamReq.destroy();
      }
    });
  } catch (err) {
    console.error('Video proxy error:', err);
    if (!res.headersSent) {
      return res.status(500).json({ success: false, message: 'Failed to process download stream' });
    }
  }
});

/**
 * POST /api/v1/downloads/:downloadId/complete
 * Records successful download completion and updates quota used count atomically.
 */
export const completeDownload = asyncHandler(async (req, res) => {
  const { fileSize } = req.body || {};
  const token = req.headers['x-download-token'] || req.headers['x-session-token'] || req.downloadSessionToken;
  try {
    const result = await completeVideoDownload({
      downloadId: req.params.downloadId,
      user: req.user,
      fileSize: parseInt(fileSize, 10) || 0,
      token,
    });
    return sendSuccess(res, result.download, result.message || 'Download completed successfully');
  } catch (err) {
    const status = err.statusCode || 500;
    return res.status(status).json({
      success: false,
      message: err.message || 'Failed to complete download',
    });
  }
});

/**
 * POST /api/v1/downloads/:downloadId/cancel
 * Cancels a pending or processing download and safely releases reserved quota.
 */
export const cancelDownload = asyncHandler(async (req, res) => {
  const { reason } = req.body || {};
  try {
    const result = await cancelVideoDownload({
      downloadId: req.params.downloadId,
      user: req.user,
      reason,
    });
    return sendSuccess(res, result.download, result.message || 'Download cancelled successfully');
  } catch (err) {
    const status = err.statusCode || 500;
    return res.status(status).json({
      success: false,
      message: err.message || 'Failed to cancel download',
    });
  }
});
