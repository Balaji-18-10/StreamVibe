import Comment from '../models/Comment.model.js';
import CommentHistory from '../models/CommentHistory.model.js';
import CommentTranslation from '../models/CommentTranslation.model.js';
import Report from '../models/Report.model.js';
import Video from '../models/Video.model.js';
import User from '../models/User.model.js';
import Like from '../models/Like.model.js';
import { asyncHandler, sendSuccess, getPagination, buildPaginationMeta } from '../utils/apiHelpers.js';
import { createNotification } from '../utils/notificationHelper.js';
import { toggleLike } from './like.controller.js';
import translationService from '../services/translation.service.js';
import moderationService from '../services/moderation.service.js';
import submissionRateLimiter from '../services/submissionRateLimiter.service.js';
import captchaService from '../services/captcha.service.js';
import logger from '../utils/logger.js';
import {
  COMMENT_EDIT_WINDOW_MINUTES,
  COMMENT_DELETE_WINDOW_MINUTES,
  sanitizeCommentText,
  sanitizeLocation,
  detectLanguage,
  extractMentions,
  isValidLanguageCode,
  SUPPORTED_LANGUAGES,
} from '../utils/commentHelpers.js';

// GET /api/v1/comments/captcha/challenge
export const getCaptchaChallenge = asyncHandler(async (req, res) => {
  const challenge = captchaService.generateLocalChallenge({
    userId: req.user?._id?.toString() || 'anon',
    ip: req.ip,
  });
  return sendSuccess(res, challenge, 'Captcha challenge generated');
});

// GET /api/v1/comments/video/:videoId
export const getVideoComments = asyncHandler(async (req, res) => {
  const { videoId } = req.params;
  const { page, limit, skip } = getPagination(req.query);
  const { sort = 'relevant' } = req.query;

  const video = await Video.findById(videoId, '_id');
  if (!video) {
    return res.status(404).json({ success: false, message: 'Video not found.' });
  }

  // Fetch top-level comments (parentComment: null)
  // Include active comments OR soft-deleted parent comments that still have replies
  const isPrivileged = req.user && req.user.role === 'admin';
  const query = {
    video: videoId,
    parentComment: null,
    $or: [
      { isDeleted: { $ne: true } },
      { isDeleted: true, replyCount: { $gt: 0 } },
    ],
  };

  // Only author or admin can view comments held for review
  if (!isPrivileged) {
    if (req.user) {
      query.$and = [
        {
          $or: [
            { isHeldForReview: { $ne: true } },
            { author: req.user._id, isHeldForReview: true },
          ],
        },
      ];
    } else {
      query.isHeldForReview = { $ne: true };
    }
  }

  // Determine sort order; isPinned always takes precedence at the top
  let sortOption;
  switch (sort) {
    case 'newest':
      sortOption = { isPinned: -1, createdAt: -1 };
      break;
    case 'oldest':
      sortOption = { isPinned: -1, createdAt: 1 };
      break;
    case 'liked':
    case 'most_liked':
      sortOption = { isPinned: -1, likeCount: -1, createdAt: -1 };
      break;
    case 'relevant':
    case 'most_relevant':
      sortOption = { isPinned: -1, likeCount: -1, replyCount: -1, createdAt: -1 };
      break;
    case 'top':
    default:
      sortOption = { isPinned: -1, likeCount: -1, createdAt: -1 };
      break;
  }

  const [comments, total] = await Promise.all([
    Comment.find(query)
      .sort(sortOption)
      .skip(skip)
      .limit(limit)
      .populate('author', 'username displayName avatar')
      .populate('user', 'username displayName avatar')
      .populate('mentions', 'username displayName avatar'),
    Comment.countDocuments(query),
  ]);

  // If user is authenticated, attach their reaction status (isLiked, isDisliked, myReaction)
  let userLikesMap = new Map();
  if (req.user && comments.length > 0) {
    const commentIds = comments.map((c) => c._id);
    const userLikes = await Like.find({
      user: req.user._id,
      entityType: 'Comment',
      entityId: { $in: commentIds },
    });
    userLikes.forEach((l) => userLikesMap.set(l.entityId.toString(), l.type));
  }

  const formattedComments = comments.map((c) => {
    const obj = c.toObject({ virtuals: true });
    const reaction = userLikesMap.get(c._id.toString());
    obj.isLiked = reaction === 'like';
    obj.isDisliked = reaction === 'dislike';
    obj.myReaction = reaction || null;

    // Security: Do not expose moderation internals to ordinary users
    if (!isPrivileged) {
      delete obj.moderationRiskScore;
      delete obj.moderationFlags;
      delete obj.reportCount;
    }
    return obj;
  });

  return sendSuccess(res, {
    comments: formattedComments,
    pagination: buildPaginationMeta(total, page, limit),
  });
});

// GET /api/v1/comments/:commentId/replies
export const getReplies = asyncHandler(async (req, res) => {
  const { commentId } = req.params;
  const { page, limit, skip } = getPagination(req.query);

  const parent = await Comment.findById(commentId, '_id');
  if (!parent) {
    return res.status(404).json({ success: false, message: 'Comment not found.' });
  }

  const isPrivileged = req.user && req.user.role === 'admin';
  const query = {
    parentComment: commentId,
    $or: [
      { isDeleted: { $ne: true } },
      { isDeleted: true, replyCount: { $gt: 0 } },
    ],
  };

  // Only author or admin can view replies held for review
  if (!isPrivileged) {
    if (req.user) {
      query.$and = [
        {
          $or: [
            { isHeldForReview: { $ne: true } },
            { author: req.user._id, isHeldForReview: true },
          ],
        },
      ];
    } else {
      query.isHeldForReview = { $ne: true };
    }
  }

  const [replies, total] = await Promise.all([
    Comment.find(query)
      .sort({ createdAt: 1 })
      .skip(skip)
      .limit(limit)
      .populate('author', 'username displayName avatar')
      .populate('user', 'username displayName avatar')
      .populate('mentions', 'username displayName avatar'),
    Comment.countDocuments(query),
  ]);

  // If user is authenticated, attach their reaction status
  let userLikesMap = new Map();
  if (req.user && replies.length > 0) {
    const replyIds = replies.map((r) => r._id);
    const userLikes = await Like.find({
      user: req.user._id,
      entityType: 'Comment',
      entityId: { $in: replyIds },
    });
    userLikes.forEach((l) => userLikesMap.set(l.entityId.toString(), l.type));
  }

  const formattedReplies = replies.map((r) => {
    const obj = r.toObject({ virtuals: true });
    const reaction = userLikesMap.get(r._id.toString());
    obj.isLiked = reaction === 'like';
    obj.isDisliked = reaction === 'dislike';
    obj.myReaction = reaction || null;

    // Security: Do not expose moderation internals to ordinary users
    if (!isPrivileged) {
      delete obj.moderationRiskScore;
      delete obj.moderationFlags;
      delete obj.reportCount;
    }
    return obj;
  });

  return sendSuccess(res, {
    replies: formattedReplies,
    pagination: buildPaginationMeta(total, page, limit),
  });
});

// POST /api/v1/comments/video/:videoId
export const addComment = asyncHandler(async (req, res) => {
  const { videoId } = req.params;
  const {
    content,
    parentComment: parentCommentId,
    location,
    originalLanguage,
    language,
    captchaToken,
    challengeId,
  } = req.body;

  // 1. Check user comment restrictions & auto-lift expired restrictions
  if (req.user?.isCommentRestricted) {
    const isStillRestricted =
      !req.user.commentRestrictedUntil || new Date(req.user.commentRestrictedUntil) > new Date();

    if (isStillRestricted) {
      return res.status(403).json({
        success: false,
        message: 'Your account is temporarily restricted from posting comments due to policy violations.',
        restrictedUntil: req.user.commentRestrictedUntil,
      });
    } else {
      // Auto-lift expired restriction
      await User.findByIdAndUpdate(req.user._id, {
        isCommentRestricted: false,
        commentRestrictedUntil: null,
      });
      req.user.isCommentRestricted = false;
      req.user.commentRestrictedUntil = null;
    }
  }

  const sanitizedContent = sanitizeCommentText(content);
  if (!sanitizedContent) {
    return res.status(400).json({ success: false, message: 'Comment content cannot be empty.' });
  }

  if (sanitizedContent.length > 2000) {
    return res.status(400).json({ success: false, message: 'Comment cannot exceed 2000 characters.' });
  }

  // 2. Validate CAPTCHA if provided
  let hasValidCaptcha = false;
  if (captchaToken) {
    const captchaRes = await captchaService.verify({
      token: captchaToken,
      challengeId,
      ip: req.ip,
      userId: req.user._id.toString(),
    });
    if (captchaRes.success) {
      hasValidCaptcha = true;
    } else {
      return res.status(400).json({
        success: false,
        message: captchaRes.message || 'CAPTCHA verification failed.',
        captchaRequired: true,
      });
    }
  }

  // 3. Layered submission rate limit check (distributed cooldown & burst detection)
  const rateCheck = await submissionRateLimiter.checkRateLimitAsync({
    userId: req.user._id.toString(),
    ip: req.ip,
    hasValidCaptcha,
  });

  if (!rateCheck.allowed) {
    const statusCode = rateCheck.captchaRequired ? 403 : 429;
    return res.status(statusCode).json({
      success: false,
      message: rateCheck.reason,
      retryAfterSeconds: rateCheck.retryAfterSeconds,
      captchaRequired: rateCheck.captchaRequired,
    });
  }

  const video = await Video.findById(videoId);
  if (!video) {
    return res.status(404).json({ success: false, message: 'Video not found.' });
  }

  let finalParentId = null;
  let parentComment = null;

  if (parentCommentId) {
    parentComment = await Comment.findById(parentCommentId);
    if (!parentComment) {
      return res.status(404).json({ success: false, message: 'Parent comment not found.' });
    }
    if (parentComment.video.toString() !== videoId.toString()) {
      return res.status(400).json({ success: false, message: 'Parent comment belongs to a different video.' });
    }

    // Keep replies one level deep: if replying to a reply, attach to the top-level parent
    finalParentId = parentComment.parentComment ? parentComment.parentComment : parentComment._id;
  }

  // 4. Abuse & Spam Detection
  // Fetch recent comments by this user to detect identical comments across videos
  const recentComments = await Comment.find({ author: req.user._id })
    .sort({ createdAt: -1 })
    .limit(5)
    .select('content');

  const evaluation = moderationService.evaluate({
    content: sanitizedContent,
    authorId: req.user._id,
    videoId,
    recentAuthorComments: recentComments.map((c) => c.content),
  });

  // Block high-risk abuse / violent threats immediately
  if (evaluation.isHighRisk || evaluation.action === 'block') {
    return res.status(400).json({
      success: false,
      message: 'Comment blocked: violates community guidelines regarding safety and abuse.',
      reasons: evaluation.reasons,
      flags: evaluation.flags,
    });
  }

  const isHeldForReview = Boolean(evaluation.isWarning || evaluation.action === 'hold_for_review');

  const sanitizedLoc = sanitizeLocation(location);
  const detectedLang = detectLanguage(sanitizedContent, originalLanguage || language);

  // Extract and validate @username mentions
  const mentionedUsernames = extractMentions(sanitizedContent);
  let mentionedUsers = [];
  if (mentionedUsernames.length > 0) {
    mentionedUsers = await User.find({
      username: { $in: mentionedUsernames },
      _id: { $ne: req.user._id },
    }).select('_id username displayName');
  }
  const mentionIds = mentionedUsers.map((u) => u._id);

  const comment = await Comment.create({
    content: sanitizedContent,
    author: req.user._id,
    user: req.user._id,
    video: videoId,
    parentComment: finalParentId,
    originalLanguage: detectedLang,
    location: sanitizedLoc,
    mentions: mentionIds,
    editVersion: 1,
    isEdited: false,
    isDeleted: false,
    isHeldForReview,
    moderationRiskScore: evaluation.riskScore,
    moderationFlags: evaluation.flags,
  });

  // Record submission in rate limiter
  submissionRateLimiter.recordSubmission({
    userId: req.user._id.toString(),
    ip: req.ip,
    captchaUsed: hasValidCaptcha,
  });

  // If held for review, automatically generate a pending moderation report
  if (isHeldForReview) {
    await Report.create({
      reporter: req.user._id,
      entityType: 'Comment',
      entityId: comment._id,
      reason: evaluation.flags.includes('profanity_or_slur')
        ? 'offensive_content'
        : evaluation.flags.includes('threat_or_violence')
        ? 'threats'
        : 'spam',
      description: `Automatically held for moderation review: ${evaluation.reasons.join('; ')}`,
      status: 'pending',
      riskScore: evaluation.riskScore,
      riskFlags: evaluation.flags,
      statusHistory: [
        {
          status: 'pending',
          changedBy: req.user._id,
          changedAt: new Date(),
          notes: 'System held comment for review due to warning threshold.',
        },
      ],
    });
  }

  // Record creation in CommentHistory
  await CommentHistory.create({
    comment: comment._id,
    user: req.user._id,
    action: 'create',
    previousContent: '',
    updatedContent: sanitizedContent,
    location: sanitizedLoc,
    editVersion: 1,
  });

  // Increment video total comment count
  await Video.findByIdAndUpdate(videoId, { $inc: { commentCount: 1 } });

  // If this was a reply, increment parent's replyCount
  if (finalParentId) {
    await Comment.findByIdAndUpdate(finalParentId, { $inc: { replyCount: 1 } });
  }

  // Populate author, user & mentions details for immediate client display
  const populatedComment = await Comment.findById(comment._id)
    .populate('author', 'username displayName avatar')
    .populate('user', 'username displayName avatar')
    .populate('mentions', 'username displayName avatar');

  // Trigger notifications (only if not held for review)
  if (!isHeldForReview) {
    const notifiedUsers = new Set();

    if (finalParentId && parentComment) {
      const parentAuthorId = parentComment.author.toString();
      if (parentAuthorId !== req.user._id.toString()) {
        await createNotification({
          recipient: parentComment.author,
          sender: req.user._id,
          type: 'comment_reply',
          entityType: 'Comment',
          entityId: comment._id,
          message: `${req.user.displayName || req.user.username} replied to your comment.`,
        });
        notifiedUsers.add(parentAuthorId);
      }
    } else {
      const videoOwnerId = video.owner.toString();
      if (videoOwnerId !== req.user._id.toString()) {
        await createNotification({
          recipient: video.owner,
          sender: req.user._id,
          type: 'new_comment',
          entityType: 'Comment',
          entityId: comment._id,
          message: `${req.user.displayName || req.user.username} commented on your video.`,
        });
        notifiedUsers.add(videoOwnerId);
      }
    }

    // Mention notifications (skip if already notified as parent author or video owner)
    for (const user of mentionedUsers) {
      const uidStr = user._id.toString();
      if (!notifiedUsers.has(uidStr) && uidStr !== req.user._id.toString()) {
        await createNotification({
          recipient: user._id,
          sender: req.user._id,
          type: 'comment_mention',
          entityType: 'Comment',
          entityId: comment._id,
          message: `${req.user.displayName || req.user.username} mentioned you in a comment.`,
        });
        notifiedUsers.add(uidStr);
      }
    }
  }

  // Record submission in rate limiter
  await submissionRateLimiter.recordSubmissionAsync({
    userId: req.user._id.toString(),
    ip: req.ip,
    captchaUsed: hasValidCaptcha,
  });

  const successMessage = isHeldForReview
    ? 'Your comment has been submitted and is pending moderation review.'
    : 'Comment added successfully';

  return sendSuccess(
    res,
    { comment: populatedComment, isHeldForReview },
    successMessage,
    201
  );
});

// PATCH /api/v1/comments/:commentId
export const updateComment = asyncHandler(async (req, res) => {
  const { commentId } = req.params;
  const { content, editVersion, location } = req.body;

  const sanitizedContent = sanitizeCommentText(content);
  if (!sanitizedContent) {
    return res.status(400).json({ success: false, message: 'Comment content cannot be empty.' });
  }

  if (sanitizedContent.length > 2000) {
    return res.status(400).json({ success: false, message: 'Comment cannot exceed 2000 characters.' });
  }

  const comment = await Comment.findById(commentId);
  if (!comment) {
    return res.status(404).json({ success: false, message: 'Comment not found.' });
  }

  if (comment.isDeleted) {
    return res.status(400).json({ success: false, message: 'Cannot edit a deleted comment.' });
  }

  // Verify authorship (only original author can edit)
  if (comment.author.toString() !== req.user._id.toString()) {
    return res.status(403).json({ success: false, message: 'Not authorized to edit this comment.' });
  }

  // Enforce configurable edit window (default 15 minutes)
  const editWindowMs = COMMENT_EDIT_WINDOW_MINUTES * 60 * 1000;
  const elapsed = Date.now() - new Date(comment.createdAt).getTime();
  if (elapsed > editWindowMs) {
    return res.status(403).json({
      success: false,
      message: `Comment can only be edited within ${COMMENT_EDIT_WINDOW_MINUTES} minutes of posting.`,
    });
  }

  // Optimistic concurrency control via editVersion
  if (editVersion !== undefined && Number(editVersion) !== comment.editVersion) {
    return res.status(409).json({
      success: false,
      message: 'This comment has been modified by another session. Please refresh and try again.',
      currentEditVersion: comment.editVersion,
    });
  }

  const sanitizedLoc = location !== undefined ? sanitizeLocation(location) : comment.location;

  // Extract updated mentions
  const mentionedUsernames = extractMentions(sanitizedContent);
  let mentionedUsers = [];
  if (mentionedUsernames.length > 0) {
    mentionedUsers = await User.find({
      username: { $in: mentionedUsernames },
      _id: { $ne: req.user._id },
    }).select('_id username displayName');
  }
  const newMentionIds = mentionedUsers.map((u) => u._id);

  // Send notifications only to newly mentioned users (avoiding duplicates)
  const existingMentionStrs = new Set((comment.mentions || []).map((m) => m.toString()));
  for (const user of mentionedUsers) {
    const uidStr = user._id.toString();
    if (!existingMentionStrs.has(uidStr) && uidStr !== req.user._id.toString()) {
      await createNotification({
        recipient: user._id,
        sender: req.user._id,
        type: 'comment_mention',
        entityType: 'Comment',
        entityId: comment._id,
        message: `${req.user.displayName || req.user.username} mentioned you in a comment.`,
      });
    }
  }

  // Record audit history before applying updates
  await CommentHistory.create({
    comment: comment._id,
    user: req.user._id,
    action: 'edit',
    previousContent: comment.content,
    updatedContent: sanitizedContent,
    location: sanitizedLoc,
    editVersion: comment.editVersion,
  });

  const currentVersion = comment.editVersion;
  const updateFields = {
    content: sanitizedContent,
    mentions: newMentionIds,
    isEdited: true,
    editedAt: new Date(),
  };
  if (location !== undefined) {
    updateFields.location = sanitizedLoc;
  }

  const updatedComment = await Comment.findOneAndUpdate(
    { _id: comment._id, editVersion: currentVersion, isDeleted: false },
    {
      $set: updateFields,
      $inc: { editVersion: 1 },
    },
    { returnDocument: 'after' }
  );

  if (!updatedComment) {
    return res.status(409).json({
      success: false,
      message: 'This comment has been modified by another session. Please refresh and try again.',
    });
  }

  // Invalidate old cached translations for this comment upon content edit
  await CommentTranslation.deleteMany({ comment: comment._id });

  const populated = await Comment.findById(comment._id)
    .populate('author', 'username displayName avatar')
    .populate('user', 'username displayName avatar')
    .populate('mentions', 'username displayName avatar');

  return sendSuccess(res, { comment: populated }, 'Comment updated successfully');
});

// DELETE /api/v1/comments/:commentId
export const deleteComment = asyncHandler(async (req, res) => {
  const { commentId } = req.params;

  const comment = await Comment.findById(commentId);
  if (!comment) {
    return res.status(404).json({ success: false, message: 'Comment not found.' });
  }

  if (comment.isDeleted) {
    return res.status(400).json({ success: false, message: 'Comment is already deleted.' });
  }

  const video = await Video.findById(comment.video, 'owner');
  const isAuthor = comment.author.toString() === req.user._id.toString();
  const isVideoOwner = video && video.owner.toString() === req.user._id.toString();
  const isAdmin = req.user?.role === 'admin';

  // Either comment author, video creator or admin can delete comments
  if (!isAuthor && !isVideoOwner && !isAdmin) {
    return res.status(403).json({ success: false, message: 'Not authorized to delete this comment.' });
  }

  // If author (and not admin or video owner), enforce deletion time window (default 15 minutes)
  if (isAuthor && !isAdmin && !isVideoOwner) {
    const deleteWindowMs = COMMENT_DELETE_WINDOW_MINUTES * 60 * 1000;
    const elapsed = Date.now() - new Date(comment.createdAt).getTime();
    if (elapsed > deleteWindowMs) {
      return res.status(403).json({
        success: false,
        message: `Comment can only be deleted within ${COMMENT_DELETE_WINDOW_MINUTES} minutes of posting.`,
      });
    }
  }

  // Record audit history before soft deletion
  await CommentHistory.create({
    comment: comment._id,
    user: req.user._id,
    action: 'delete',
    previousContent: comment.content,
    updatedContent: '[This comment has been deleted]',
    location: comment.location,
    editVersion: comment.editVersion,
  });

  // Soft delete: retain thread structure and child replies
  comment.isDeleted = true;
  comment.deletedAt = new Date();
  comment.deletedBy = req.user._id;
  comment.content = '[This comment has been deleted]';
  await comment.save();

  // Decrement video count
  await Video.findByIdAndUpdate(comment.video, { $inc: { commentCount: -1 } });

  // If this was a reply, decrement parent's replyCount
  if (comment.parentComment) {
    await Comment.findByIdAndUpdate(comment.parentComment, { $inc: { replyCount: -1 } });
  }

  return sendSuccess(res, { commentId: comment._id, isDeleted: true }, 'Comment deleted successfully');
});

// GET /api/v1/comments/:commentId/history
export const getCommentHistory = asyncHandler(async (req, res) => {
  const { commentId } = req.params;

  const comment = await Comment.findById(commentId);
  if (!comment) {
    return res.status(404).json({ success: false, message: 'Comment not found.' });
  }

  const isAuthor = comment.author.toString() === req.user._id.toString();
  const video = await Video.findById(comment.video, 'owner');
  const isVideoOwner = video && video.owner.toString() === req.user._id.toString();
  const isAdmin = req.user?.role === 'admin';

  // Protect history from unauthorized modification; do not expose private moderation information to ordinary users
  if (!isAuthor && !isVideoOwner && !isAdmin) {
    return res.status(403).json({ success: false, message: 'Not authorized to view comment history.' });
  }

  const history = await CommentHistory.find({ comment: commentId })
    .sort({ createdAt: -1 })
    .populate('user', 'username displayName avatar');

  return sendSuccess(res, { history });
});

// PATCH /api/v1/comments/:commentId/pin
export const pinComment = asyncHandler(async (req, res) => {
  const { commentId } = req.params;

  const comment = await Comment.findById(commentId);
  if (!comment) {
    return res.status(404).json({ success: false, message: 'Comment not found.' });
  }

  if (comment.isDeleted) {
    return res.status(400).json({ success: false, message: 'Cannot pin a deleted comment.' });
  }

  if (comment.parentComment) {
    return res.status(400).json({ success: false, message: 'Only top-level comments can be pinned.' });
  }

  const video = await Video.findById(comment.video, 'owner');
  if (!video || video.owner.toString() !== req.user._id.toString()) {
    return res.status(403).json({ success: false, message: 'Only the video creator can pin comments.' });
  }

  if (comment.isPinned) {
    // Unpin
    comment.isPinned = false;
    await comment.save();
    return sendSuccess(res, { comment, isPinned: false }, 'Comment unpinned');
  } else {
    // Unpin any existing pinned comment on this video
    await Comment.updateMany({ video: video._id, isPinned: true }, { isPinned: false });
    comment.isPinned = true;
    await comment.save();
    return sendSuccess(res, { comment, isPinned: true }, 'Comment pinned');
  }
});

// GET /api/v1/comments/mentions/suggest?q=query
export const getMentionSuggestions = asyncHandler(async (req, res) => {
  const { q = '' } = req.query;
  const clean = q.replace(/^@/, '').trim();
  if (!clean) {
    return sendSuccess(res, { suggestions: [] });
  }

  // Escape special regex characters to prevent ReDoS
  const escaped = clean.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const users = await User.find({
    $or: [
      { username: { $regex: escaped, $options: 'i' } },
      { displayName: { $regex: escaped, $options: 'i' } },
    ],
  })
    .select('_id username displayName avatar')
    .limit(10);

  return sendSuccess(res, { suggestions: users });
});

// POST /api/v1/comments/:commentId/like
export const likeComment = asyncHandler(async (req, res, next) => {
  req.params.entityType = 'comment';
  req.params.entityId = req.params.commentId;
  req.body.type = 'like';
  return toggleLike(req, res, next);
});

// POST /api/v1/comments/:commentId/dislike
export const dislikeComment = asyncHandler(async (req, res, next) => {
  req.params.entityType = 'comment';
  req.params.entityId = req.params.commentId;
  req.body.type = 'dislike';
  return toggleLike(req, res, next);
});

// GET /api/v1/comments/:commentId/translate?targetLanguage=ta
export const translateComment = asyncHandler(async (req, res) => {
  const { commentId } = req.params;
  const targetLanguage = (
    req.query.targetLanguage ||
    req.query.targetLang ||
    req.user?.preferredLanguage ||
    'en'
  )
    .trim()
    .toLowerCase();

  // Validate target language code
  if (!isValidLanguageCode(targetLanguage)) {
    return res.status(400).json({
      success: false,
      message: `Target language "${targetLanguage}" is not supported. Supported languages: ${Object.keys(SUPPORTED_LANGUAGES).join(', ')}`,
    });
  }

  // Validate comment exists and is active
  const comment = await Comment.findById(commentId);
  if (!comment) {
    return res.status(404).json({ success: false, message: 'Comment not found.' });
  }

  if (comment.isDeleted) {
    return res.status(400).json({ success: false, message: 'Cannot translate a deleted comment.' });
  }

  const originalText = comment.content;
  if (!originalText || !originalText.trim()) {
    return res.status(400).json({ success: false, message: 'Comment text is empty.' });
  }

  const sourceLanguage = (comment.originalLanguage || detectLanguage(originalText) || 'en')
    .trim()
    .toLowerCase();

  // If source and target are identical, return original directly without provider calls
  if (sourceLanguage === targetLanguage) {
    return sendSuccess(res, {
      commentId: comment._id,
      originalText,
      translatedText: originalText,
      sourceLanguage,
      targetLanguage,
      fromCache: false,
      isOriginal: true,
      provider: 'identity',
    });
  }

  // Check cache for this comment, targetLanguage, and editVersion
  const cached = await CommentTranslation.findOne({
    comment: comment._id,
    targetLanguage,
    editVersion: comment.editVersion || 1,
  });

  if (cached) {
    return sendSuccess(res, {
      commentId: comment._id,
      originalText,
      translatedText: cached.translatedText,
      sourceLanguage: cached.sourceLanguage,
      targetLanguage: cached.targetLanguage,
      fromCache: true,
      provider: cached.provider,
    });
  }

  // Translate via pluggable translation service
  try {
    const result = await translationService.translate({
      text: originalText,
      sourceLanguage,
      targetLanguage,
    });

    // Save to translation cache
    await CommentTranslation.findOneAndUpdate(
      {
        comment: comment._id,
        targetLanguage,
        editVersion: comment.editVersion || 1,
      },
      {
        comment: comment._id,
        sourceLanguage: result.sourceLanguage,
        targetLanguage: result.targetLanguage,
        originalText,
        translatedText: result.translatedText,
        editVersion: comment.editVersion || 1,
        provider: result.provider,
      },
      { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true }
    );

    return sendSuccess(res, {
      commentId: comment._id,
      originalText,
      translatedText: result.translatedText,
      sourceLanguage: result.sourceLanguage,
      targetLanguage: result.targetLanguage,
      fromCache: false,
      provider: result.provider,
    });
  } catch (error) {
    logger.error(`Translation error for comment ${commentId}:`, error.message);
    return res.status(502).json({
      success: false,
      message: `Failed to translate comment: ${error.message}`,
    });
  }
});
