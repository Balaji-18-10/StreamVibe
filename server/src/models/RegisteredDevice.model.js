import mongoose from 'mongoose';

const registeredDeviceSchema = new mongoose.Schema(
  {
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: [true, 'User reference is required'],
      index: true,
    },
    deviceId: {
      type: String,
      required: [true, 'Device ID is required'],
      trim: true,
    },
    deviceName: {
      type: String,
      default: 'Web Browser',
      trim: true,
      maxlength: [100, 'Device name cannot exceed 100 characters'],
    },
    deviceType: {
      type: String,
      enum: ['desktop', 'mobile', 'tablet', 'browser', 'other'],
      default: 'browser',
    },
    browser: {
      type: String,
      default: 'Unknown Browser',
      trim: true,
    },
    operatingSystem: {
      type: String,
      default: 'Unknown OS',
      trim: true,
    },
    lastSeenAt: {
      type: Date,
      default: Date.now,
      index: true,
    },
    registeredAt: {
      type: Date,
      default: Date.now,
    },
    isActive: {
      type: Boolean,
      default: true,
      index: true,
    },
    revokedAt: {
      type: Date,
      default: null,
    },
    revokedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    fingerprintHash: {
      type: String,
      default: '',
      select: false, // Auxiliary risk signal only; not exposed in standard queries (not tamper-proof auth)
    },
  },
  {
    timestamps: true,
  }
);

// Compound index guaranteeing single record per user per deviceId
registeredDeviceSchema.index({ user: 1, deviceId: 1 }, { unique: true });
registeredDeviceSchema.index({ user: 1, isActive: 1 });

export default mongoose.model('RegisteredDevice', registeredDeviceSchema);
