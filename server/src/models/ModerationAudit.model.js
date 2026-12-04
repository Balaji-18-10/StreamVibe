/**
 * Moderation Action Audit History Model
 *
 * Immutably tracks every moderation decision, action, status update, warning,
 * comment removal, or restriction issued by an administrator or moderator.
 */

import mongoose from 'mongoose';

const moderationAuditSchema = new mongoose.Schema(
  {
    action: {
      type: String,
      required: true,
      enum: [
        'dismiss_report',
        'mark_under_review',
        'remove_comment',
        'restore_comment',
        'warn_user',
        'restrict_user',
        'unrestrict_user',
      ],
      index: true,
    },
    moderator: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    targetComment: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Comment',
      default: null,
      index: true,
    },
    targetUser: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
      index: true,
    },
    report: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Report',
      default: null,
      index: true,
    },
    reason: {
      type: String,
      default: '',
      trim: true,
    },
    previousStatus: {
      type: String,
      default: '',
    },
    updatedStatus: {
      type: String,
      default: '',
    },
    notes: {
      type: String,
      default: '',
      maxlength: [2000, 'Notes cannot exceed 2000 characters'],
      trim: true,
    },
    metadata: {
      type: mongoose.Schema.Types.Mixed,
      default: {},
    },
  },
  {
    timestamps: { createdAt: true, updatedAt: false }, // Immutable append-only audit trail
    toJSON: { virtuals: true },
    toObject: { virtuals: true },
  }
);

moderationAuditSchema.index({ targetComment: 1, createdAt: -1 });
moderationAuditSchema.index({ targetUser: 1, createdAt: -1 });
moderationAuditSchema.index({ moderator: 1, createdAt: -1 });
moderationAuditSchema.index({ createdAt: -1 });

export default mongoose.model('ModerationAudit', moderationAuditSchema);
