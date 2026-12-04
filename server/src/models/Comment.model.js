import mongoose from 'mongoose';

const commentSchema = new mongoose.Schema(
  {
    content: {
      type: String,
      required: [true, 'Comment content is required'],
      trim: true,
      maxlength: [2000, 'Comment cannot exceed 2000 characters'],
    },
    // User / Author reference (dual-mapped for backward compatibility)
    author: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
    },
    video: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Video',
      required: true,
    },
    // Support nested replies (one level deep, YouTube style)
    parentComment: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Comment',
      default: null,
    },
    // Multilingual & metadata
    originalLanguage: {
      type: String,
      trim: true,
      maxlength: 10,
      default: 'en',
    },
    // Optional user-provided location
    location: {
      type: String,
      trim: true,
      maxlength: [100, 'Location cannot exceed 100 characters'],
      default: '',
    },
    // Edit tracking & concurrency protection
    isEdited: {
      type: Boolean,
      default: false,
    },
    editedAt: {
      type: Date,
      default: null,
    },
    editVersion: {
      type: Number,
      default: 1,
      min: 1,
    },
    // Soft deletion
    isDeleted: {
      type: Boolean,
      default: false,
    },
    deletedAt: {
      type: Date,
      default: null,
    },
    deletedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    // User mentions
    mentions: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'User',
      },
    ],
    // Interactions & Stats
    likeCount: { type: Number, default: 0, min: 0 },
    dislikeCount: { type: Number, default: 0, min: 0 },
    replyCount: { type: Number, default: 0, min: 0 },
    isPinned: { type: Boolean, default: false },

    // Phase 4: Moderation & Reports
    reportCount: { type: Number, default: 0, min: 0 },
    isHeldForReview: { type: Boolean, default: false },
    moderationRiskScore: { type: Number, default: 0, min: 0, max: 100 },
    moderationFlags: [{ type: String }],
  },
  {
    timestamps: true,
    toJSON: { virtuals: true },
    toObject: { virtuals: true },
  }
);

// Synchronize author and user fields
commentSchema.pre('save', function (next) {
  if (this.author && !this.user) {
    this.user = this.author;
  } else if (this.user && !this.author) {
    this.author = this.user;
  }
  next();
});

// Virtual alias for text
commentSchema.virtual('text').get(function () {
  return this.content;
});

// Indexes
commentSchema.index({ video: 1, parentComment: 1, isDeleted: 1, createdAt: -1 });
commentSchema.index({ video: 1, parentComment: 1, isPinned: -1, likeCount: -1, createdAt: -1 });
commentSchema.index({ video: 1, parentComment: 1, isPinned: -1, likeCount: -1, replyCount: -1, createdAt: -1 });
commentSchema.index({ video: 1, parentComment: 1, isPinned: -1, createdAt: -1 });
commentSchema.index({ video: 1, parentComment: 1, isPinned: -1, createdAt: 1 });
commentSchema.index({ video: 1, isHeldForReview: 1, createdAt: -1 });
commentSchema.index({ author: 1 });
commentSchema.index({ user: 1 });
commentSchema.index({ mentions: 1 });
commentSchema.index({ createdAt: -1 });

export default mongoose.model('Comment', commentSchema);
