import mongoose from 'mongoose';

const commentTranslationSchema = new mongoose.Schema(
  {
    comment: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Comment',
      required: true,
      index: true,
    },
    sourceLanguage: {
      type: String,
      required: true,
      trim: true,
      lowercase: true,
    },
    targetLanguage: {
      type: String,
      required: true,
      trim: true,
      lowercase: true,
    },
    originalText: {
      type: String,
      required: true,
    },
    translatedText: {
      type: String,
      required: true,
    },
    editVersion: {
      type: Number,
      required: true,
      default: 1,
    },
    provider: {
      type: String,
      default: 'mymemory',
      trim: true,
    },
  },
  { timestamps: true }
);

// Compound unique index ensuring fast lookups and preventing duplicate cached translations
commentTranslationSchema.index(
  { comment: 1, targetLanguage: 1, editVersion: 1 },
  { unique: true }
);

export default mongoose.model('CommentTranslation', commentTranslationSchema);
