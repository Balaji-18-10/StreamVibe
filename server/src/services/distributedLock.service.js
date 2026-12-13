/**
 * Distributed Lock Service
 * Provides atomic MongoDB-backed lease locking with monotonic fencing tokens,
 * lease renewal, expired-worker recovery, and owner-verified release.
 */

import crypto from 'crypto';
import DistributedLock from '../models/DistributedLock.model.js';
import logger from '../utils/logger.js';

export const DEFAULT_LOCK_LEASE_MS = 60 * 1000; // 60 seconds default lease

/**
 * Attempts to atomically acquire a named distributed lock with a finite lease duration.
 *
 * @param {string} lockName Unique lock key (e.g. 'subscription_reconciliation')
 * @param {object} [options]
 * @param {string} [options.ownerToken] Custom worker identity token
 * @param {number} [options.leaseMs=60000] Lease TTL in milliseconds
 * @param {Date} [options.now] Clock override for deterministic testing
 * @param {object} [options.metadata] Non-sensitive operational metadata
 * @returns {Promise<{
 *   acquired: boolean,
 *   lockName: string,
 *   ownerToken?: string,
 *   fenceToken?: number,
 *   expiresAt?: Date,
 *   dbError?: boolean,
 *   reason?: string
 * }>}
 */
export async function acquireDistributedLock(lockName, options = {}) {
  const now = options.now ? new Date(options.now) : new Date();
  const leaseMs = Math.max(100, Number(options.leaseMs) || DEFAULT_LOCK_LEASE_MS);
  const expiresAt = new Date(now.getTime() + leaseMs);
  const ownerToken =
    options.ownerToken ||
    `worker_${process.pid}_${crypto.randomBytes(8).toString('hex')}`;

  try {
    const acquiredDoc = await DistributedLock.findOneAndUpdate(
      {
        lockName,
        expiresAt: { $lte: now },
      },
      {
        $set: {
          ownerToken,
          acquiredAt: now,
          renewedAt: null,
          expiresAt,
          metadata: options.metadata || { pid: process.pid },
        },
        $inc: {
          fenceToken: 1,
        },
      },
      {
        upsert: true,
        returnDocument: 'after',
        setDefaultsOnInsert: false,
      }
    );

    if (!acquiredDoc) {
      return {
        acquired: false,
        lockName,
        reason: 'LOCK_HELD_BY_OTHER_OWNER',
      };
    }

    logger.info(
      `[DistributedLock] Acquired '${lockName}' (owner=${ownerToken}, fence=${acquiredDoc.fenceToken}, expiresAt=${acquiredDoc.expiresAt.toISOString()})`
    );

    return {
      acquired: true,
      lockName,
      ownerToken: acquiredDoc.ownerToken,
      fenceToken: acquiredDoc.fenceToken,
      acquiredAt: acquiredDoc.acquiredAt,
      expiresAt: acquiredDoc.expiresAt,
    };
  } catch (err) {
    // MongoDB E11000 indicates another worker holds an active (unexpired) lock
    if (err?.code === 11000) {
      return {
        acquired: false,
        lockName,
        reason: 'LOCK_HELD_BY_OTHER_OWNER',
      };
    }

    logger.error(`[DistributedLock] MongoDB error acquiring '${lockName}': ${err.message}`);
    return {
      acquired: false,
      lockName,
      dbError: true,
      reason: `DATABASE_ERROR: ${err.message}`,
    };
  }
}

/**
 * Renews an active distributed lock lease ONLY if the caller still owns the matching
 * ownerToken and fenceToken and the lease has not yet expired.
 *
 * @param {object} lockHandle
 * @param {string} lockHandle.lockName
 * @param {string} lockHandle.ownerToken
 * @param {number} lockHandle.fenceToken
 * @param {object} [options]
 * @param {number} [options.leaseMs=60000]
 * @param {Date} [options.now]
 * @returns {Promise<{ renewed: boolean, expiresAt?: Date, reason?: string }>}
 */
export async function renewDistributedLock(lockHandle, options = {}) {
  if (!lockHandle?.lockName || !lockHandle?.ownerToken || !lockHandle?.fenceToken) {
    return { renewed: false, reason: 'INVALID_LOCK_HANDLE' };
  }

  const now = options.now ? new Date(options.now) : new Date();
  const leaseMs = Math.max(100, Number(options.leaseMs) || DEFAULT_LOCK_LEASE_MS);
  const newExpiresAt = new Date(now.getTime() + leaseMs);

  try {
    const updated = await DistributedLock.findOneAndUpdate(
      {
        lockName: lockHandle.lockName,
        ownerToken: lockHandle.ownerToken,
        fenceToken: lockHandle.fenceToken,
        expiresAt: { $gt: now },
      },
      {
        $set: {
          renewedAt: now,
          expiresAt: newExpiresAt,
        },
      },
      { returnDocument: 'after' }
    );

    if (!updated) {
      logger.warn(
        `[DistributedLock] Lease renewal failed/lost for '${lockHandle.lockName}' (owner=${lockHandle.ownerToken}, fence=${lockHandle.fenceToken})`
      );
      return { renewed: false, reason: 'LOCK_LOST_OR_EXPIRED' };
    }

    logger.info(
      `[DistributedLock] Renewed lease for '${lockHandle.lockName}' (fence=${lockHandle.fenceToken}, expiresAt=${updated.expiresAt.toISOString()})`
    );

    return {
      renewed: true,
      expiresAt: updated.expiresAt,
    };
  } catch (err) {
    logger.error(`[DistributedLock] MongoDB error renewing '${lockHandle.lockName}': ${err.message}`);
    return {
      renewed: false,
      dbError: true,
      reason: `DATABASE_ERROR: ${err.message}`,
    };
  }
}

/**
 * Verifies whether a lock handle still holds a valid non-expired lease (fencing check).
 */
export async function verifyLockOwnership(lockHandle, now = new Date()) {
  if (!lockHandle?.lockName || !lockHandle?.ownerToken || !lockHandle?.fenceToken) {
    return false;
  }
  try {
    const doc = await DistributedLock.findOne({
      lockName: lockHandle.lockName,
      ownerToken: lockHandle.ownerToken,
      fenceToken: lockHandle.fenceToken,
      expiresAt: { $gt: new Date(now) },
    })
      .select('_id')
      .lean();
    return Boolean(doc);
  } catch {
    return false;
  }
}

/**
 * Releases a distributed lock ONLY if the caller still matches both ownerToken and fenceToken.
 * Marks the lease expired rather than deleting the document so fenceToken remains strictly monotonic.
 *
 * @param {object} lockHandle
 * @returns {Promise<{ released: boolean, reason?: string }>}
 */
export async function releaseDistributedLock(lockHandle) {
  if (!lockHandle?.lockName || !lockHandle?.ownerToken || !lockHandle?.fenceToken) {
    return { released: false, reason: 'INVALID_LOCK_HANDLE' };
  }

  try {
    const releasedDoc = await DistributedLock.findOneAndUpdate(
      {
        lockName: lockHandle.lockName,
        ownerToken: lockHandle.ownerToken,
        fenceToken: lockHandle.fenceToken,
      },
      {
        $set: {
          ownerToken: '__released__',
          expiresAt: new Date(0),
        },
      },
      { returnDocument: 'after' }
    );

    if (!releasedDoc) {
      logger.warn(
        `[DistributedLock] Stale owner refused to release '${lockHandle.lockName}' (owner=${lockHandle.ownerToken}, fence=${lockHandle.fenceToken})`
      );
      return { released: false, reason: 'NOT_LOCK_OWNER_OR_EXPIRED' };
    }

    logger.info(
      `[DistributedLock] Released '${lockHandle.lockName}' (owner=${lockHandle.ownerToken}, fence=${lockHandle.fenceToken})`
    );
    return { released: true };
  } catch (err) {
    logger.error(`[DistributedLock] MongoDB error releasing '${lockHandle.lockName}': ${err.message}`);
    return {
      released: false,
      dbError: true,
      reason: `DATABASE_ERROR: ${err.message}`,
    };
  }
}
