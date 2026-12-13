import { Router } from 'express';
import { protect, protectDownloadAccess } from '../middleware/auth.middleware.js';
import {
  getDownloadQuota,
  getDownloadEntitlement,
  getHistory,
  getDevices,
  revokeDeviceHandler,
  requestDownload,
  getStatus,
  downloadVideoFile,
  completeDownload,
  cancelDownload,
} from '../controllers/download.controller.js';

const router = Router();

// Entitlement, quota and history inspection (strict user authentication)
router.get('/quota', protect, getDownloadQuota);
router.get('/entitlement', protect, getDownloadEntitlement);
router.get('/history', protect, getHistory);

// Phase 4: Registered Device Management (strict user authentication)
router.get('/devices', protect, getDevices);
router.delete('/devices/:deviceId', protect, revokeDeviceHandler);
router.post('/devices/:deviceId/revoke', protect, revokeDeviceHandler);

// Secure Download Workflow endpoints
router.post('/request', protect, requestDownload);
router.get('/:downloadId/status', protect, getStatus);
router.get('/:downloadId/file', protectDownloadAccess, downloadVideoFile);
router.post('/:downloadId/complete', protectDownloadAccess, completeDownload);
router.post('/:downloadId/cancel', protect, cancelDownload);

export default router;
