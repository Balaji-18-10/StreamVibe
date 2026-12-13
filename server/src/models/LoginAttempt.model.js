import mongoose from 'mongoose';
import {
  createClientMetadataFields,
  createLocationMetadataField,
} from '../utils/loginSecurityHelpers.js';

/**
 * Immutable audit trail of authentication attempts, anomaly signals, and OTP outcomes.
 */
const loginAttemptSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
      index: true,
    },
    attemptedIdentifier: {
      type: String,
      required: [true, 'Attempted identifier is required'],
      trim: true,
      lowercase: true,
      maxlength: 254,
    },
    authMethod: {
      type: String,
      enum: ['password', 'google', 'otp', 'refresh'],
      required: true,
      default: 'password',
    },
    outcome: {
      type: String,
      enum: [
        'success',
        'failed_credentials',
        'otp_required',
        'otp_verified',
        'otp_failed',
        'blocked',
        'error',
      ],
      required: [true, 'Login attempt outcome is required'],
      index: true,
    },
    ipAddress: {
      type: String,
      default: '',
      trim: true,
      maxlength: 64,
    },
    ...createClientMetadataFields(),
    ...createLocationMetadataField(),
    isNewDevice: {
      type: Boolean,
      default: false,
    },
    isNewBrowser: {
      type: Boolean,
      default: false,
    },
    isNewIp: {
      type: Boolean,
      default: false,
    },
    isNewLocation: {
      type: Boolean,
      default: false,
    },
    timestamp: {
      type: Date,
      default: Date.now,
      required: true,
    },
  },
  {
    timestamps: false,
  }
);

loginAttemptSchema.index({ userId: 1, timestamp: -1 });
loginAttemptSchema.index({ attemptedIdentifier: 1, timestamp: -1 });
loginAttemptSchema.index({ ipAddress: 1, timestamp: -1 });
// Retain security audit logs for 180 days via TTL
loginAttemptSchema.index({ timestamp: 1 }, { expireAfterSeconds: 180 * 24 * 60 * 60 });

export default mongoose.model('LoginAttempt', loginAttemptSchema);
