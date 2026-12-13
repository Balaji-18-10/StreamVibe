import mongoose from 'mongoose';
import {
  createClientMetadataFields,
  createLocationMetadataField,
} from '../utils/loginSecurityHelpers.js';

/**
 * Tracks individual authenticated user sessions across browsers and devices
 * to support session inspection, theme auditing, and per-session revocation.
 */
const userSessionSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: [true, 'User ID is required'],
      index: true,
    },
    sid: {
      type: String,
      required: [true, 'Session identifier (sid) is required'],
      unique: true,
      trim: true,
      maxlength: 128,
    },
    refreshTokenHash: {
      type: String,
      required: [true, 'Hashed refresh token is required'],
      trim: true,
      select: false,
    },
    ...createClientMetadataFields(),
    ipAddress: {
      type: String,
      default: '',
      trim: true,
      maxlength: 64,
    },
    ...createLocationMetadataField(),
    themeAtLogin: {
      type: String,
      enum: ['light', 'dark'],
      required: [true, 'Theme at login is required'],
      default: 'dark',
    },
    isRevoked: {
      type: Boolean,
      default: false,
      index: true,
    },
    revokedAt: {
      type: Date,
      default: null,
    },
    lastActivityAt: {
      type: Date,
      default: Date.now,
      index: true,
    },
    expiresAt: {
      type: Date,
      required: [true, 'Session expiry timestamp is required'],
    },
  },
  {
    timestamps: true,
  }
);

// Query and automatic TTL cleanup indexes (application checks must still verify !isRevoked && expiresAt > now)
userSessionSchema.index({ userId: 1, isRevoked: 1, expiresAt: -1 });
userSessionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export default mongoose.model('UserSession', userSessionSchema);
