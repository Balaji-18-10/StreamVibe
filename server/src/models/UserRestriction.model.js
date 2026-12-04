/**
 * User Comment Restriction Model
 *
 * Tracks administrative restrictions and warnings issued against abusive accounts.
 */

import mongoose from 'mongoose';

const userRestrictionSchema = new mongoose.Schema(
  {
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    restrictionType: {
      type: String,
      enum: ['comment_warning', 'comment_cooldown', 'comment_restricted', 'captcha_required'],
      default: 'comment_restricted',
      required: true,
    },
    reason: {
      type: String,
      required: true,
      trim: true,
    },
    issuedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    expiresAt: {
      type: Date,
      default: null, // null = permanent until manually removed
      index: true,
    },
    isActive: {
      type: Boolean,
      default: true,
      index: true,
    },
    notes: {
      type: String,
      default: '',
      trim: true,
    },
  },
  {
    timestamps: true,
    toJSON: { virtuals: true },
    toObject: { virtuals: true },
  }
);

userRestrictionSchema.index({ user: 1, isActive: 1, expiresAt: 1 });
userRestrictionSchema.index({ createdAt: -1 });

export default mongoose.model('UserRestriction', userRestrictionSchema);
