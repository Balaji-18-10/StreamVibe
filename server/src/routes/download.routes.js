import { Router } from 'express';
import { protect } from '../middleware/auth.middleware.js';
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

// All download endpoints strictly require authentication
router.use(protect);

// Entitlement, quota and history inspection
router.get('/quota', getDownloadQuota);
router.get('/entitlement', getDownloadEntitlement);
router.get('/history', getHistory);

// Phase 4: Registered Device Management
router.get('/devices', getDevices);
router.delete('/devices/:deviceId', revokeDeviceHandler);
router.post('/devices/:deviceId/revoke', revokeDeviceHandler);

// Secure Download Workflow endpoints
router.post('/request', requestDownload);
router.get('/:downloadId/status', getStatus);
router.get('/:downloadId/file', downloadVideoFile);
router.post('/:downloadId/complete', completeDownload);
router.post('/:downloadId/cancel', cancelDownload);

export default router;
