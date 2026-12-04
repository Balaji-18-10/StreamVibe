import mongoose from 'mongoose';

const commentHistorySchema = new mongoose.Schema(
  {
    comment: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Comment',
      required: [true, 'Comment reference is required'],
      index: true,
    },
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: [true, 'User reference is required'],
    },
    action: {
      type: String,
      enum: ['create', 'edit', 'delete', 'restore'],
      required: [true, 'Action type is required'],
    },
    previousContent: {
      type: String,
      default: '',
    },
    updatedContent: {
      type: String,
      default: '',
    },
    location: {
      type: String,
      default: '',
    },
    editVersion: {
      type: Number,
      default: 1,
    },
  },
  {
    timestamps: { createdAt: true, updatedAt: false }, // Immutable append-only audit trail
    toJSON: { virtuals: true },
    toObject: { virtuals: true },
  }
);

commentHistorySchema.index({ comment: 1, createdAt: -1 });
commentHistorySchema.index({ user: 1, createdAt: -1 });

export default mongoose.model('CommentHistory', commentHistorySchema);
