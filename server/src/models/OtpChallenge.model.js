import mongoose from 'mongoose';
import {
  createClientMetadataFields,
  createLocationMetadataField,
} from '../utils/loginSecurityHelpers.js';

/**
 * Stores single-use, hashed OTP verification challenges for unfamiliar login activity.
 */
const otpChallengeSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: [true, 'User ID is required'],
      index: true,
    },
    otpHash: {
      type: String,
      required: [true, 'Hashed OTP is required'],
      trim: true,
      select: false,
    },
    challengeTokenHash: {
      type: String,
      required: [true, 'Hashed challenge token is required'],
      unique: true,
      trim: true,
      select: false,
    },
    channel: {
      type: String,
      enum: ['email', 'sms'],
      required: [true, 'OTP delivery channel is required'],
    },
    purpose: {
      type: String,
      enum: ['login', 'delete_account'],
      default: 'login',
      index: true,
    },
    maskedDestination: {
      type: String,
      required: [true, 'Masked destination is required'],
      trim: true,
      maxlength: 120,
    },
    authMethod: {
      type: String,
      enum: ['password', 'google'],
      default: 'password',
    },
    rememberMe: {
      type: Boolean,
      default: true,
    },
    attempts: {
      type: Number,
      default: 0,
      min: [0, 'Attempts cannot be negative'],
    },
    maxAttempts: {
      type: Number,
      default: 5,
      min: [1, 'maxAttempts must be at least 1'],
      max: [20, 'maxAttempts cannot exceed 20'],
    },
    resendCount: {
      type: Number,
      default: 0,
      min: [0, 'resendCount cannot be negative'],
    },
    lastSentAt: {
      type: Date,
      default: Date.now,
    },
    deviceContext: {
      ipAddress: { type: String, default: '', trim: true, maxlength: 64 },
      ...createClientMetadataFields(),
      ...createLocationMetadataField(),
      deviceLabel: { type: String, default: 'Unknown Device', trim: true, maxlength: 150 },
    },
    anomalySignals: {
      isNewDevice: { type: Boolean, default: false },
      isNewBrowser: { type: Boolean, default: false },
      isNewIp: { type: Boolean, default: false },
      isNewLocation: { type: Boolean, default: false },
    },
    expiresAt: {
      type: Date,
      required: [true, 'OTP expiry timestamp is required'],
    },
    consumedAt: {
      type: Date,
      default: null,
      index: true,
    },
    createdAt: {
      type: Date,
      default: Date.now,
      required: true,
    },
  },
  {
    timestamps: false,
  }
);

// Query & TTL cleanup indexes (runtime verification must still reject consumed, maxed-out, or expired records)
otpChallengeSchema.index({ userId: 1, consumedAt: 1, expiresAt: -1 });
otpChallengeSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export default mongoose.model('OtpChallenge', otpChallengeSchema);
