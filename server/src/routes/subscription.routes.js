import { Router } from 'express';
import {
  toggleSubscription,
  getSubscriptionStatus,
  getSubscribedChannels,
  getChannelSubscribers,
  updateNotificationLevel,
} from '../controllers/subscription.controller.js';
import {
  createSubscription,
  verifySubscriptionPayment,
  getMySubscription,
  cancelSubscription,
  getSubscriptionHistory,
  triggerSubscriptionReconciliation,
} from '../controllers/userSubscription.controller.js';
import { protect, optionalAuth, authorize } from '../middleware/auth.middleware.js';

const router = Router();

// Phase 6 Steps 2, 4, 5 & 7: Razorpay Recurring Subscription Creation, Verification, Lifecycle & Admin Reconcile
router.post('/create', protect, createSubscription);
router.post('/verify-payment', protect, verifySubscriptionPayment);
router.post('/cancel', protect, cancelSubscription);
router.post('/reconcile', protect, authorize('admin'), triggerSubscriptionReconciliation);
router.get('/me', protect, getMySubscription);
router.get('/me/subscription', protect, getMySubscription);
router.get('/history', protect, getSubscriptionHistory);

router.post('/:channelId', protect, toggleSubscription);
router.get('/:channelId/status', optionalAuth, getSubscriptionStatus);
router.get('/me/channels', protect, getSubscribedChannels);
router.get('/:channelId/subscribers', getChannelSubscribers);
router.patch('/:channelId/notifications', protect, updateNotificationLevel);

export default router;
