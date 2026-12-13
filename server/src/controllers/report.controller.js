import mongoose from 'mongoose';
import Report from '../models/Report.model.js';
import Video from '../models/Video.model.js';
import Comment from '../models/Comment.model.js';
import CommentHistory from '../models/CommentHistory.model.js';
import CommentTranslation from '../models/CommentTranslation.model.js';
import ModerationAudit from '../models/ModerationAudit.model.js';
import UserRestriction from '../models/UserRestriction.model.js';
import User from '../models/User.model.js';
import Like from '../models/Like.model.js';
import { createNotification } from '../utils/notificationHelper.js';
import moderationService from '../services/moderation.service.js';
import { asyncHandler, sendSuccess, getPagination, buildPaginationMeta } from '../utils/apiHelpers.js';

const VALID_REASONS = [
  'spam',
  'harassment',
  'hate_speech',
  'offensive_content',
  'threats',
  'malicious_links',
  'impersonation',
  'misleading',
  'violence',
  'copyright',
  'other',
];
const VALID_STATUSES = ['pending', 'under_review', 'reviewed', 'resolved', 'dismissed'];
const VALID_ACTIONS = [
  'none',
  'content_removed',
  'content_restored',
  'user_warned',
  'user_restricted',
  'dismissed',
];

// POST /api/v1/reports
export const createReport = asyncHandler(async (req, res) => {
  const { entityType, entityId, reason, description } = req.body;

  if (!entityType || !['Video', 'Comment'].includes(entityType)) {
    return res.status(400).json({
      success: false,
      message: 'Invalid entityType. Must be either "Video" or "Comment".',
    });
  }

  if (!entityId || !mongoose.Types.ObjectId.isValid(entityId)) {
    return res.status(400).json({
      success: false,
      message: 'Valid entityId is required.',
    });
  }

  if (!reason || !VALID_REASONS.includes(reason)) {
    return res.status(400).json({
      success: false,
      message: `Invalid reason. Allowed reasons: ${VALID_REASONS.join(', ')}`,
    });
  }

  if (description && description.length > 1000) {
    return res.status(400).json({
      success: false,
      message: 'Description cannot exceed 1000 characters.',
    });
  }

  let targetComment = null;
  let targetVideo = null;

  // Verify entity existence and enforce reporting rules
  if (entityType === 'Video') {
    targetVideo = await Video.findById(entityId);
    if (!targetVideo) {
      return res.status(404).json({ success: false, message: 'Reported video not found.' });
    }
    // Prevent users from reporting their own video
    if (targetVideo.owner && targetVideo.owner.toString() === req.user._id.toString()) {
      return res.status(400).json({ success: false, message: 'You cannot report your own video.' });
    }
  } else if (entityType === 'Comment') {
    targetComment = await Comment.findById(entityId);
    if (!targetComment) {
      return res.status(404).json({ success: false, message: 'Reported comment not found.' });
    }
    if (targetComment.isDeleted) {
      return res.status(400).json({ success: false, message: 'Cannot report a deleted comment.' });
    }
    // Prevent users from reporting their own comment
    const commentAuthorId = targetComment.author || targetComment.user;
    if (commentAuthorId && commentAuthorId.toString() === req.user._id.toString()) {
      return res.status(400).json({ success: false, message: 'You cannot report your own comment.' });
    }
  }

  // Prevent duplicate active reports from the same user for the same content
  const existingActiveReport = await Report.findOne({
    reporter: req.user._id,
    entityType,
    entityId,
    status: { $in: ['pending', 'under_review', 'reviewed'] },
  });

  if (existingActiveReport) {
    return res.status(409).json({
      success: false,
      message: 'You have already submitted an active report for this content.',
    });
  }

  // Evaluate risk factors for comment reports
  let riskScore = 0;
  let riskFlags = [];
  if (entityType === 'Comment' && targetComment) {
    const evaluation = moderationService.evaluate({ content: targetComment.content });
    riskScore = evaluation.riskScore;
    riskFlags = evaluation.flags;
  }

  let report;
  try {
    report = await Report.create({
      reporter: req.user._id,
      entityType,
      entityId,
      reason,
      description: description ? description.trim() : '',
      status: 'pending',
      riskScore,
      riskFlags,
      statusHistory: [
        {
          status: 'pending',
          changedBy: req.user._id,
          changedAt: new Date(),
          notes: 'User submitted content report.',
        },
      ],
    });
  } catch (createErr) {
    if (createErr.code === 11000) {
      return res.status(409).json({
        success: false,
        message: 'You have already submitted an active report for this content.',
      });
    }
    throw createErr;
  }

  // Increment reportCount on Comment model without deleting or hiding it
  if (entityType === 'Comment' && targetComment) {
    await Comment.findByIdAndUpdate(entityId, { $inc: { reportCount: 1 } });
  }

  const populated = await Report.findById(report._id).populate('reporter', 'username displayName avatar');

  return sendSuccess(
    res,
    { report: populated },
    'Thank you for reporting this content. Our moderation team will review it shortly.',
    201
  );
});

// GET /api/v1/reports/my
export const getMyReports = asyncHandler(async (req, res) => {
  const reports = await Report.find({ reporter: req.user._id })
    .populate('entityId')
    .sort({ createdAt: -1 });

  return sendSuccess(res, { reports });
});

// ─── ADMIN ENDPOINTS ──────────────────────────────────────────

// GET /api/v1/admin/stats
export const getAdminStats = asyncHandler(async (req, res) => {
  const [
    totalUsers,
    totalVideos,
    totalReports,
    pendingReports,
    underReviewReports,
    resolvedReports,
    dismissedReports,
    recentUsers,
    recentVideos,
  ] = await Promise.all([
    User.countDocuments(),
    Video.countDocuments(),
    Report.countDocuments(),
    Report.countDocuments({ status: 'pending' }),
    Report.countDocuments({ status: { $in: ['under_review', 'reviewed'] } }),
    Report.countDocuments({ status: 'resolved' }),
    Report.countDocuments({ status: 'dismissed' }),
    User.find()
      .sort({ createdAt: -1 })
      .limit(5)
      .select('username displayName avatar email role createdAt warningCount isCommentRestricted'),
    Video.find()
      .sort({ createdAt: -1 })
      .limit(5)
      .populate('owner', 'username displayName avatar')
      .select('title thumbnail views createdAt isPublished category type'),
  ]);

  return sendSuccess(res, {
    stats: {
      totalUsers,
      totalVideos,
      totalReports,
      pendingReports,
      underReviewReports,
      resolvedReports,
      dismissedReports,
      recentUsers,
      recentVideos,
    },
  });
});

// GET /api/v1/admin/reports
export const getReports = asyncHandler(async (req, res) => {
  const { page, limit, skip } = getPagination(req.query, 10);
  const { status, reason, entityType, search, dateFrom, dateTo } = req.query;

  const filter = {};

  if (status && status !== 'all') {
    if (status === 'under_review') {
      filter.status = { $in: ['under_review', 'reviewed'] };
    } else if (VALID_STATUSES.includes(status)) {
      filter.status = status;
    }
  }

  if (reason && reason !== 'all' && VALID_REASONS.includes(reason)) {
    filter.reason = reason;
  }

  if (entityType && entityType !== 'all' && ['Video', 'Comment'].includes(entityType)) {
    filter.entityType = entityType;
  }

  if (dateFrom || dateTo) {
    filter.createdAt = {};
    if (dateFrom) filter.createdAt.$gte = new Date(dateFrom);
    if (dateTo) filter.createdAt.$lte = new Date(dateTo);
  }

  if (search && search.trim()) {
    filter.$or = [
      { description: { $regex: search.trim(), $options: 'i' } },
      { reason: { $regex: search.trim(), $options: 'i' } },
    ];
  }

  const [total, rawReports] = await Promise.all([
    Report.countDocuments(filter),
    Report.find(filter)
      .populate('reporter', 'username displayName avatar')
      .populate('reviewedBy', 'username displayName avatar')
      .populate({
        path: 'entityId',
        populate: [
          { path: 'author', select: 'username displayName avatar warningCount isCommentRestricted' },
          { path: 'owner', select: 'username displayName avatar' },
          { path: 'video', select: 'title _id' },
        ],
      })
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit),
  ]);

  // Batch aggregate total report counts for entities on this page (N+1 query optimization)
  const entityIds = rawReports
    .map((r) => r.entityId?._id || r.entityId)
    .filter(Boolean);

  let countsMap = new Map();
  if (entityIds.length > 0) {
    const counts = await Report.aggregate([
      { $match: { entityId: { $in: entityIds } } },
      { $group: { _id: '$entityId', count: { $sum: 1 } } },
    ]);
    counts.forEach((c) => countsMap.set(c._id.toString(), c.count));
  }

  // Batch fetch any existing translations for Comment entities on this page
  const commentEntityIds = rawReports
    .filter((r) => r.entityType === 'Comment' && r.entityId)
    .map((r) => (r.entityId?._id || r.entityId).toString());

  let translationsMap = new Map();
  if (commentEntityIds.length > 0) {
    const translations = await CommentTranslation.find({
      comment: { $in: commentEntityIds },
    })
      .sort({ createdAt: -1 })
      .select('comment sourceLanguage targetLanguage translatedText')
      .lean();

    translations.forEach((t) => {
      const cid = t.comment.toString();
      if (!translationsMap.has(cid)) {
        translationsMap.set(cid, t);
      }
    });
  }

  const enrichedReports = rawReports.map((r) => {
    const obj = r.toObject({ virtuals: true });
    const eid = (r.entityId?._id || r.entityId)?.toString();
    obj.totalReportsForEntity = countsMap.get(eid) || 1;
    if (r.entityType === 'Comment' && eid) {
      obj.translation = translationsMap.get(eid) || null;
    }
    return obj;
  });

  return sendSuccess(res, {
    reports: enrichedReports,
    pagination: buildPaginationMeta(total, page, limit),
  });
});

// GET /api/v1/admin/reports/:reportId
export const getReportById = asyncHandler(async (req, res) => {
  const { reportId } = req.params;

  if (!mongoose.Types.ObjectId.isValid(reportId)) {
    return res.status(400).json({ success: false, message: 'Invalid report ID.' });
  }

  const report = await Report.findById(reportId)
    .populate('reporter', 'username displayName avatar')
    .populate('reviewedBy', 'username displayName avatar')
    .populate({
      path: 'entityId',
      populate: [
        { path: 'author', select: 'username displayName avatar warningCount isCommentRestricted commentRestrictedUntil' },
        { path: 'owner', select: 'username displayName avatar' },
        { path: 'video', select: 'title _id' },
      ],
    })
    .populate('statusHistory.changedBy', 'username displayName avatar');

  if (!report) {
    return res.status(404).json({ success: false, message: 'Report not found.' });
  }

  const obj = report.toObject({ virtuals: true });

  // Attach translations if available
  if (report.entityType === 'Comment' && report.entityId) {
    const translation = await CommentTranslation.findOne({ comment: report.entityId._id || report.entityId })
      .sort({ createdAt: -1 });
    obj.translation = translation || null;
  }

  return sendSuccess(res, { report: obj });
});

// PATCH /api/v1/admin/reports/:reportId
export const updateReport = asyncHandler(async (req, res) => {
  const { reportId } = req.params;
  const { status, moderationAction, moderatorNotes } = req.body;

  if (!mongoose.Types.ObjectId.isValid(reportId)) {
    return res.status(400).json({ success: false, message: 'Invalid report ID.' });
  }

  const report = await Report.findById(reportId);
  if (!report) {
    return res.status(404).json({ success: false, message: 'Report not found.' });
  }

  const previousStatus = report.status;

  if (status !== undefined) {
    if (!VALID_STATUSES.includes(status)) {
      return res.status(400).json({
        success: false,
        message: `Invalid status. Allowed statuses: ${VALID_STATUSES.join(', ')}`,
      });
    }
    report.status = status;
  }

  if (moderationAction !== undefined) {
    if (!VALID_ACTIONS.includes(moderationAction)) {
      return res.status(400).json({
        success: false,
        message: `Invalid moderation action. Allowed actions: ${VALID_ACTIONS.join(', ')}`,
      });
    }
    report.moderationAction = moderationAction;
  }

  const cleanNotes = moderatorNotes ? moderatorNotes.trim() : '';
  if (moderatorNotes !== undefined) {
    report.moderatorNotes = cleanNotes;
  }

  report.reviewedBy = req.user._id;
  report.reviewedAt = new Date();

  // Append to status history audit trail
  if (status && status !== previousStatus) {
    report.statusHistory.push({
      status,
      changedBy: req.user._id,
      changedAt: new Date(),
      notes: cleanNotes || `Status changed from ${previousStatus} to ${status}`,
    });

    // Record in global ModerationAudit log
    await ModerationAudit.create({
      action: status === 'under_review' ? 'mark_under_review' : status === 'dismissed' ? 'dismiss_report' : 'mark_under_review',
      moderator: req.user._id,
      report: report._id,
      targetComment: report.entityType === 'Comment' ? report.entityId : null,
      previousStatus,
      updatedStatus: status,
      notes: cleanNotes,
    });
  }

  await report.save();

  const updated = await Report.findById(report._id)
    .populate('reporter', 'username displayName avatar')
    .populate('reviewedBy', 'username displayName avatar')
    .populate('entityId');

  return sendSuccess(res, { report: updated }, 'Report updated successfully.');
});

// POST /api/v1/admin/comments/:commentId/moderate
export const moderateComment = asyncHandler(async (req, res) => {
  const { commentId } = req.params;
  const { action, notes = '', durationHours = 24 } = req.body;

  if (!mongoose.Types.ObjectId.isValid(commentId)) {
    return res.status(400).json({ success: false, message: 'Invalid comment ID.' });
  }

  const comment = await Comment.findById(commentId);
  if (!comment) {
    return res.status(404).json({ success: false, message: 'Comment not found.' });
  }

  const authorId = comment.author || comment.user;
  const cleanNotes = notes.trim();

  switch (action) {
    // ── 1. Dismiss Reports ────────────────────────────────────
    case 'dismiss': {
      await Report.updateMany(
        { entityType: 'Comment', entityId: comment._id, status: { $in: ['pending', 'under_review', 'reviewed'] } },
        {
          status: 'dismissed',
          moderationAction: 'dismissed',
          moderatorNotes: cleanNotes || 'Reports dismissed by administrator.',
          reviewedBy: req.user._id,
          reviewedAt: new Date(),
          $push: {
            statusHistory: {
              status: 'dismissed',
              changedBy: req.user._id,
              changedAt: new Date(),
              notes: cleanNotes || 'Reports dismissed by administrator.',
            },
          },
        }
      );

      // Unmark held for review if previously held
      if (comment.isHeldForReview) {
        comment.isHeldForReview = false;
        await comment.save();
      }

      await ModerationAudit.create({
        action: 'dismiss_report',
        moderator: req.user._id,
        targetComment: comment._id,
        targetUser: authorId,
        previousStatus: 'pending',
        updatedStatus: 'dismissed',
        notes: cleanNotes,
      });

      return sendSuccess(res, { commentId: comment._id, status: 'dismissed' }, 'Reports dismissed successfully.');
    }

    // ── 2. Mark Under Review ──────────────────────────────────
    case 'under_review': {
      await Report.updateMany(
        { entityType: 'Comment', entityId: comment._id, status: { $in: ['pending', 'reviewed'] } },
        {
          status: 'under_review',
          moderatorNotes: cleanNotes || 'Marked under review.',
          reviewedBy: req.user._id,
          reviewedAt: new Date(),
          $push: {
            statusHistory: {
              status: 'under_review',
              changedBy: req.user._id,
              changedAt: new Date(),
              notes: cleanNotes || 'Under investigation by moderation team.',
            },
          },
        }
      );

      await ModerationAudit.create({
        action: 'mark_under_review',
        moderator: req.user._id,
        targetComment: comment._id,
        targetUser: authorId,
        previousStatus: 'pending',
        updatedStatus: 'under_review',
        notes: cleanNotes,
      });

      return sendSuccess(res, { commentId: comment._id, status: 'under_review' }, 'Marked under review.');
    }

    // ── 3. Soft Delete Comment ────────────────────────────────
    case 'soft_delete': {
      if (comment.isDeleted) {
        return res.status(400).json({ success: false, message: 'Comment is already deleted.' });
      }

      const previousContent = comment.content;

      // Soft delete: keep reply tree intact
      comment.isDeleted = true;
      comment.deletedAt = new Date();
      comment.deletedBy = req.user._id;
      comment.content = '[This comment has been removed by a moderator]';
      await comment.save();

      // Record audit history before soft deletion
      await CommentHistory.create({
        comment: comment._id,
        user: req.user._id,
        action: 'delete',
        previousContent,
        updatedContent: '[This comment has been removed by a moderator]',
        location: comment.location,
        editVersion: comment.editVersion,
      });

      // Decrement video commentCount
      await Video.findByIdAndUpdate(comment.video, { $inc: { commentCount: -1 } });

      // Decrement parent replyCount if reply
      if (comment.parentComment) {
        await Comment.findByIdAndUpdate(comment.parentComment, { $inc: { replyCount: -1 } });
      }

      // Resolve pending reports
      await Report.updateMany(
        { entityType: 'Comment', entityId: comment._id, status: { $in: ['pending', 'under_review', 'reviewed'] } },
        {
          status: 'resolved',
          moderationAction: 'content_removed',
          moderatorNotes: cleanNotes || 'Comment removed by administrator for policy violation.',
          reviewedBy: req.user._id,
          reviewedAt: new Date(),
          $push: {
            statusHistory: {
              status: 'resolved',
              changedBy: req.user._id,
              changedAt: new Date(),
              notes: cleanNotes || 'Content removed.',
            },
          },
        }
      );

      // Record in ModerationAudit
      await ModerationAudit.create({
        action: 'remove_comment',
        moderator: req.user._id,
        targetComment: comment._id,
        targetUser: authorId,
        previousStatus: 'published',
        updatedStatus: 'removed',
        notes: cleanNotes,
        metadata: { previousContent },
      });

      return sendSuccess(res, { commentId: comment._id, isDeleted: true }, 'Comment removed successfully via soft-delete.');
    }

    // ── 4. Restore Comment ────────────────────────────────────
    case 'restore': {
      if (!comment.isDeleted) {
        return res.status(400).json({ success: false, message: 'Comment is not deleted and cannot be restored.' });
      }

      // Find original pre-deletion content from CommentHistory
      let historyEntry = await CommentHistory.findOne({
        comment: comment._id,
        action: 'delete',
        previousContent: {
          $exists: true,
          $nin: ['', '[This comment has been deleted]', '[This comment has been removed by a moderator]'],
        },
      }).sort({ createdAt: -1 });

      if (!historyEntry) {
        historyEntry = await CommentHistory.findOne({
          comment: comment._id,
          action: { $in: ['edit', 'create'] },
          updatedContent: {
            $exists: true,
            $nin: ['', '[This comment has been deleted]', '[This comment has been removed by a moderator]'],
          },
        }).sort({ createdAt: -1 });
      }

      const restoredText =
        historyEntry?.previousContent || historyEntry?.updatedContent || 'Restored comment content';

      comment.isDeleted = false;
      comment.deletedAt = null;
      comment.deletedBy = null;
      comment.content = restoredText;
      comment.isHeldForReview = false;
      await comment.save();

      // Record restore action in CommentHistory
      await CommentHistory.create({
        comment: comment._id,
        user: req.user._id,
        action: 'restore',
        previousContent: '[This comment has been removed by a moderator]',
        updatedContent: restoredText,
        location: comment.location,
        editVersion: comment.editVersion,
      });

      // Increment video commentCount
      await Video.findByIdAndUpdate(comment.video, { $inc: { commentCount: 1 } });

      // Increment parent replyCount if reply
      if (comment.parentComment) {
        await Comment.findByIdAndUpdate(comment.parentComment, { $inc: { replyCount: 1 } });
      }

      // Update associated reports
      await Report.updateMany(
        { entityType: 'Comment', entityId: comment._id },
        {
          moderationAction: 'content_restored',
          moderatorNotes: cleanNotes || 'Comment restored by administrator.',
          $push: {
            statusHistory: {
              status: 'resolved',
              changedBy: req.user._id,
              changedAt: new Date(),
              notes: cleanNotes || 'Comment restored after review.',
            },
          },
        }
      );

      await ModerationAudit.create({
        action: 'restore_comment',
        moderator: req.user._id,
        targetComment: comment._id,
        targetUser: authorId,
        previousStatus: 'removed',
        updatedStatus: 'published',
        notes: cleanNotes,
      });

      return sendSuccess(res, { commentId: comment._id, isDeleted: false, content: restoredText }, 'Comment restored successfully.');
    }

    // ── 5. Warn User ──────────────────────────────────────────
    case 'warn_user': {
      if (!authorId) {
        return res.status(400).json({ success: false, message: 'Comment author not found.' });
      }

      const updatedUser = await User.findByIdAndUpdate(
        authorId,
        { $inc: { warningCount: 1 } },
        { returnDocument: 'after' }
      );

      const warningReason = cleanNotes || 'Your comment violated StreamVibe Community Standards.';

      await UserRestriction.create({
        user: authorId,
        restrictionType: 'comment_warning',
        reason: warningReason,
        issuedBy: req.user._id,
        notes: cleanNotes,
      });

      await createNotification({
        recipient: authorId,
        sender: req.user._id,
        type: 'comment_reply',
        entityType: 'Comment',
        entityId: comment._id,
        message: `Moderation Notice: You received a community guideline warning (${updatedUser.warningCount} total). Reason: ${warningReason}`,
      });

      await ModerationAudit.create({
        action: 'warn_user',
        moderator: req.user._id,
        targetComment: comment._id,
        targetUser: authorId,
        notes: cleanNotes,
        metadata: { warningCount: updatedUser.warningCount },
      });

      return sendSuccess(res, { userId: authorId, warningCount: updatedUser.warningCount }, 'Warning issued to comment author.');
    }

    // ── 6. Restrict Commenting Privileges ──────────────────────
    case 'restrict_user': {
      if (!authorId) {
        return res.status(400).json({ success: false, message: 'Comment author not found.' });
      }

      const hours = Number(durationHours) || 24;
      const restrictedUntil = new Date(Date.now() + hours * 60 * 60 * 1000);

      await User.findByIdAndUpdate(authorId, {
        isCommentRestricted: true,
        commentRestrictedUntil: restrictedUntil,
      });

      const restrictionReason = cleanNotes || `Commenting temporarily restricted for ${hours} hours.`;

      await UserRestriction.create({
        user: authorId,
        restrictionType: 'comment_restricted',
        reason: restrictionReason,
        issuedBy: req.user._id,
        expiresAt: restrictedUntil,
        notes: cleanNotes,
      });

      await createNotification({
        recipient: authorId,
        sender: req.user._id,
        type: 'comment_reply',
        entityType: 'User',
        entityId: authorId,
        message: `Account Notice: Your commenting privileges are restricted until ${restrictedUntil.toLocaleString()}.`,
      });

      await ModerationAudit.create({
        action: 'restrict_user',
        moderator: req.user._id,
        targetComment: comment._id,
        targetUser: authorId,
        notes: cleanNotes,
        metadata: { hours, restrictedUntil },
      });

      return sendSuccess(
        res,
        { userId: authorId, isCommentRestricted: true, commentRestrictedUntil: restrictedUntil },
        `User comment privileges restricted for ${hours} hours.`
      );
    }

    default:
      return res.status(400).json({
        success: false,
        message: 'Invalid moderation action. Valid actions: dismiss, under_review, soft_delete, restore, warn_user, restrict_user.',
      });
  }
});

// GET /api/v1/admin/moderation/audit
export const getModerationAuditLogs = asyncHandler(async (req, res) => {
  const { page, limit, skip } = getPagination(req.query, 15);
  const { action, moderatorId, userId } = req.query;

  const filter = {};
  if (action) filter.action = action;
  if (moderatorId && mongoose.Types.ObjectId.isValid(moderatorId)) filter.moderator = moderatorId;
  if (userId && mongoose.Types.ObjectId.isValid(userId)) filter.targetUser = userId;

  const [total, logs] = await Promise.all([
    ModerationAudit.countDocuments(filter),
    ModerationAudit.find(filter)
      .populate('moderator', 'username displayName avatar')
      .populate('targetUser', 'username displayName avatar')
      .populate('targetComment', 'content video author isDeleted')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit),
  ]);

  return sendSuccess(res, {
    logs,
    auditLogs: logs,
    pagination: buildPaginationMeta(total, page, limit),
  });
});

// POST /api/v1/admin/reports/:reportId/takedown (Soft-delete for comments, unpublish for videos)
export const takedownReportedContent = asyncHandler(async (req, res) => {
  const { reportId } = req.params;
  const { moderatorNotes } = req.body;

  if (!mongoose.Types.ObjectId.isValid(reportId)) {
    return res.status(400).json({ success: false, message: 'Invalid report ID.' });
  }

  const report = await Report.findById(reportId);
  if (!report) {
    return res.status(404).json({ success: false, message: 'Report not found.' });
  }

  const notes = moderatorNotes?.trim() || 'Content removed by administrator.';

  // Perform takedown based on entityType
  if (report.entityType === 'Video') {
    const video = await Video.findById(report.entityId);
    if (video) {
      video.isPublished = false;
      await video.save();
    }
  } else if (report.entityType === 'Comment') {
    const comment = await Comment.findById(report.entityId);
    if (comment && !comment.isDeleted) {
      const prevContent = comment.content;
      comment.isDeleted = true;
      comment.deletedAt = new Date();
      comment.deletedBy = req.user._id;
      comment.content = '[This comment has been removed by a moderator]';
      await comment.save();

      // Record audit history before soft deletion
      await CommentHistory.create({
        comment: comment._id,
        user: req.user._id,
        action: 'delete',
        previousContent: prevContent,
        updatedContent: '[This comment has been removed by a moderator]',
        location: comment.location,
        editVersion: comment.editVersion,
      });

      // Decrement video commentCount
      await Video.findByIdAndUpdate(comment.video, { $inc: { commentCount: -1 } });

      // Decrement parent replyCount if reply
      if (comment.parentComment) {
        await Comment.findByIdAndUpdate(comment.parentComment, { $inc: { replyCount: -1 } });
      }

      await ModerationAudit.create({
        action: 'remove_comment',
        moderator: req.user._id,
        targetComment: comment._id,
        targetUser: comment.author || comment.user,
        report: report._id,
        notes,
      });
    }
  }

  // Resolve this report and any active reports for the same entity
  report.status = 'resolved';
  report.moderationAction = 'content_removed';
  report.moderatorNotes = notes;
  report.reviewedBy = req.user._id;
  report.reviewedAt = new Date();
  report.statusHistory.push({
    status: 'resolved',
    changedBy: req.user._id,
    changedAt: new Date(),
    notes,
  });
  await report.save();

  // Also auto-resolve all other pending/reviewed reports on the same entity
  await Report.updateMany(
    {
      entityType: report.entityType,
      entityId: report.entityId,
      _id: { $ne: report._id },
      status: { $in: ['pending', 'under_review', 'reviewed'] },
    },
    {
      status: 'resolved',
      moderationAction: 'content_removed',
      moderatorNotes: 'Resolved as duplicate: content was removed.',
      reviewedBy: req.user._id,
      reviewedAt: new Date(),
      $push: {
        statusHistory: {
          status: 'resolved',
          changedBy: req.user._id,
          changedAt: new Date(),
          notes: 'Resolved as duplicate: content was removed.',
        },
      },
    }
  );

  const updated = await Report.findById(report._id)
    .populate('reporter', 'username displayName avatar')
    .populate('reviewedBy', 'username displayName avatar');

  return sendSuccess(
    res,
    { report: updated },
    'Violating content was taken down and associated reports were resolved.'
  );
});
