import { Router } from 'express';
import { protect, authorize } from '../middleware/auth.middleware.js';
import {
  getAdminStats,
  getReports,
  getReportById,
  updateReport,
  takedownReportedContent,
  moderateComment,
  getModerationAuditLogs,
} from '../controllers/report.controller.js';
import {
  triggerSubscriptionReconciliation,
  triggerWebhookRecovery,
} from '../controllers/userSubscription.controller.js';

const router = Router();

// All admin routes require authentication and admin role
router.use(protect, authorize('admin'));

router.get('/stats', getAdminStats);
router.get('/reports', getReports);
router.get('/reports/:reportId', getReportById);
router.patch('/reports/:reportId', updateReport);
router.post('/reports/:reportId/takedown', takedownReportedContent);
router.post('/comments/:commentId/moderate', moderateComment);
router.get('/moderation/audit', getModerationAuditLogs);

// Admin-only subscription reconciliation & webhook recovery
router.post('/subscriptions/reconcile', triggerSubscriptionReconciliation);
router.post('/webhooks/recover', triggerWebhookRecovery);

export default router;
