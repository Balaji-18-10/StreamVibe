import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import {
  getVideoComments,
  addComment,
  updateComment,
  deleteComment,
  getReplies,
  pinComment,
  getCommentHistory,
  getMentionSuggestions,
  likeComment,
  dislikeComment,
  translateComment,
  getCaptchaChallenge,
} from '../controllers/comment.controller.js';
import { protect, optionalAuth } from '../middleware/auth.middleware.js';

const router = Router();

// Rate limiter for comment translation to protect external quotas and avoid abuse
const translationRateLimiter = rateLimit({
  windowMs: 60 * 1000, // 1 minute
  max: 60, // 60 requests per minute
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    message: 'Too many translation requests. Please wait a moment and try again.',
  },
});

// Mention autocomplete suggestions (must be before :commentId routes)
router.get('/mentions/suggest', optionalAuth, getMentionSuggestions);

// CAPTCHA challenge generator (must be before :commentId routes)
router.get('/captcha/challenge', optionalAuth, getCaptchaChallenge);

// Translation endpoint (supports optionalAuth for user preferredLanguage detection)
router.get('/:commentId/translate', optionalAuth, translationRateLimiter, translateComment);

// Top-level comments and replies (optionalAuth to attach user like/dislike reaction states)
router.get('/video/:videoId', optionalAuth, getVideoComments);
router.get('/:commentId/replies', optionalAuth, getReplies);

// Protected comment operations
router.get('/:commentId/history', protect, getCommentHistory);
router.post('/video/:videoId', protect, addComment);
router.post('/:commentId/like', protect, likeComment);
router.post('/:commentId/dislike', protect, dislikeComment);
router.patch('/:commentId', protect, updateComment);
router.delete('/:commentId', protect, deleteComment);
router.patch('/:commentId/pin', protect, pinComment);

export default router;
