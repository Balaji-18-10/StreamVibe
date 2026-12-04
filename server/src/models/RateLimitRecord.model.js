/**
 * Distributed Rate Limit Record Model
 *
 * Persists submission rate limits and progressive cooldowns in MongoDB
 * with TTL expiration so that multiple backend instances share rate limiting state.
 */

import mongoose from 'mongoose';

const rateLimitRecordSchema = new mongoose.Schema(
  {
    key: {
      type: String,
      required: true,
      unique: true,
      index: true,
    },
    lastSubmission: {
      type: Date,
      default: Date.now,
    },
    history: [
      {
        type: Date,
      },
    ],
    violations: [
      {
        type: Date,
      },
    ],
    expiresAt: {
      type: Date,
      required: true,
      index: { expireAfterSeconds: 0 },
    },
  },
  { timestamps: true }
);

export default mongoose.model('RateLimitRecord', rateLimitRecordSchema);
