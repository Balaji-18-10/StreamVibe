import mongoose from 'mongoose';
import {
  createClientMetadataFields,
  createLocationMetadataField,
} from '../utils/loginSecurityHelpers.js';

/**
 * Stores OTP-verified trusted devices per user with configurable expiration and revocation.
 */
const trustedDeviceSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: [true, 'User ID is required'],
      index: true,
    },
    deviceTrustTokenHash: {
      type: String,
      required: [true, 'Hashed device trust token is required'],
      unique: true,
      trim: true,
      select: false,
    },
    deviceLabel: {
      type: String,
      default: 'Unknown Device',
      trim: true,
      maxlength: 150,
    },
    ...createClientMetadataFields(),
    trustedIp: {
      type: String,
      default: '',
      trim: true,
      maxlength: 64,
    },
    ...createLocationMetadataField(),
    trustedUntil: {
      type: Date,
      required: [true, 'Trusted expiration timestamp is required'],
    },
    revokedAt: {
      type: Date,
      default: null,
      index: true,
    },
    lastSeenAt: {
      type: Date,
      default: Date.now,
      index: true,
    },
  },
  {
    timestamps: true,
  }
);

// Active trust lookup & automatic TTL cleanup (runtime logic must still verify !revokedAt && trustedUntil > now)
trustedDeviceSchema.index({ userId: 1, revokedAt: 1, trustedUntil: -1 });
trustedDeviceSchema.index({ trustedUntil: 1 }, { expireAfterSeconds: 0 });

export default mongoose.model('TrustedDevice', trustedDeviceSchema);
