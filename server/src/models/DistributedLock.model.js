/**
 * Distributed Lock Model
 * MongoDB-backed lease lock for multi-instance coordination (e.g. subscription reconciliation)
 * using monotonic fencing tokens and owner-scoped lease expiration.
 */

import mongoose from 'mongoose';

const distributedLockSchema = new mongoose.Schema(
  {
    lockName: {
      type: String,
      required: [true, 'Lock name is required'],
      unique: true,
      trim: true,
    },
    ownerToken: {
      type: String,
      required: true,
      trim: true,
    },
    fenceToken: {
      type: Number,
      required: true,
      default: 1,
      min: 1,
    },
    acquiredAt: {
      type: Date,
      required: true,
      default: Date.now,
    },
    renewedAt: {
      type: Date,
      default: null,
    },
    expiresAt: {
      type: Date,
      required: true,
      index: true,
    },
    metadata: {
      type: mongoose.Schema.Types.Mixed,
      default: {},
    },
  },
  {
    timestamps: true,
  }
);

export default mongoose.model('DistributedLock', distributedLockSchema);
