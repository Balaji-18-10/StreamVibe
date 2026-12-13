/**
 * StreamVibe Layered Submission Rate Limiter & Progressive Cooldown Service
 *
 * Implements:
 * - Per-user and per-IP rapid submission cooldowns (default: 3 seconds)
 * - 60-second sliding window burst limits (default: 5 comments/min)
 * - Progressive cooldown penalties for repeated rapid submission violations
 * - Automatic CAPTCHA requirement trigger on repeated violations
 */

import RateLimitRecord from '../models/RateLimitRecord.model.js';
import logger from '../utils/logger.js';

class SubmissionRateLimiterService {
  constructor(options = {}) {
    this.minIntervalMs = options.minIntervalMs || 3000; // 3 seconds between comments
    this.burstWindowMs = options.burstWindowMs || 60000; // 1 minute
    this.burstLimit = options.burstLimit || 5; // Max 5 comments per minute
    this.violationWindowMs = options.violationWindowMs || 10 * 60 * 1000; // 10 minutes history

    // In-memory tracking maps (keyed by `user:${userId}` or `ip:${ip}`)
    this.lastSubmission = new Map(); // key -> timestamp
    this.submissionHistory = new Map(); // key -> [timestamp1, timestamp2, ...]
    this.violations = new Map(); // key -> [timestamp1, timestamp2, ...]
  }

  _getKey(userId, ip) {
    if (userId) return `user:${userId}`;
    return `ip:${ip || '127.0.0.1'}`;
  }

  /**
   * Checks whether the user/IP is permitted to post a comment.
   *
   * @param {Object} params
   * @param {string} [params.userId]
   * @param {string} [params.ip]
   * @param {boolean} [params.hasValidCaptcha] - If client passed CAPTCHA
   * @returns {Object} { allowed: boolean, retryAfterSeconds: number, captchaRequired: boolean, reason?: string }
   */
  checkRateLimit({ userId, ip, hasValidCaptcha = false }) {
    if (hasValidCaptcha) {
      // User passed CAPTCHA verification; allow submission and reset violation count
      const key = this._getKey(userId, ip);
      this.violations.delete(key);
      return {
        allowed: true,
        retryAfterSeconds: 0,
        captchaRequired: false,
      };
    }

    const key = this._getKey(userId, ip);
    const now = Date.now();

    // Clean old violation records
    const recentViolations = (this.violations.get(key) || []).filter(
      (ts) => now - ts < this.violationWindowMs
    );
    this.violations.set(key, recentViolations);

    const violationCount = recentViolations.length;
    const isCaptchaRequired = violationCount >= 2;

    // Determine current effective minimum interval based on violations
    let effectiveInterval = this.minIntervalMs;
    if (violationCount >= 3) {
      effectiveInterval = 15000; // 15 seconds progressive cooldown
    } else if (violationCount >= 2) {
      effectiveInterval = 8000; // 8 seconds progressive cooldown
    }

    // 1. Check minimum interval cooldown
    const lastTime = this.lastSubmission.get(key) || 0;
    const elapsedSinceLast = now - lastTime;
    if (elapsedSinceLast < effectiveInterval) {
      const waitSeconds = Math.ceil((effectiveInterval - elapsedSinceLast) / 1000);

      // Record this violation
      recentViolations.push(now);
      this.violations.set(key, recentViolations);

      return {
        allowed: false,
        retryAfterSeconds: waitSeconds,
        captchaRequired: recentViolations.length >= 2,
        reason: `Please wait ${waitSeconds}s before posting another comment.`,
      };
    }

    // 2. Check 60-second burst window
    const recentHistory = (this.submissionHistory.get(key) || []).filter(
      (ts) => now - ts < this.burstWindowMs
    );
    this.submissionHistory.set(key, recentHistory);

    if (recentHistory.length >= this.burstLimit) {
      const oldestInWindow = recentHistory[0];
      const waitSeconds = Math.ceil((this.burstWindowMs - (now - oldestInWindow)) / 1000);

      recentViolations.push(now);
      this.violations.set(key, recentViolations);

      return {
        allowed: false,
        retryAfterSeconds: waitSeconds,
        captchaRequired: true,
        reason: `Comment rate limit reached (${this.burstLimit} comments/min). Please wait ${waitSeconds}s.`,
      };
    }

    // 3. If CAPTCHA is required due to previous violations but client did not provide valid CAPTCHA
    if (isCaptchaRequired && !hasValidCaptcha) {
      return {
        allowed: false,
        retryAfterSeconds: 0,
        captchaRequired: true,
        reason: 'Verification required: Please complete the CAPTCHA to continue posting.',
      };
    }

    return {
      allowed: true,
      retryAfterSeconds: 0,
      captchaRequired: false,
    };
  }

  /**
   * Records a successful comment submission timestamp.
   */
  recordSubmission({ userId, ip, captchaUsed = false }) {
    const key = this._getKey(userId, ip);
    const now = Date.now();

    this.lastSubmission.set(key, now);

    const history = this.submissionHistory.get(key) || [];
    history.push(now);
    this.submissionHistory.set(key, history);

    // If successfully submitted with CAPTCHA, reduce violation penalty
    if (captchaUsed) {
      const violations = this.violations.get(key) || [];
      if (violations.length > 0) {
        violations.pop();
        this.violations.set(key, violations);
      }
    }
  }

  /**
   * Distributed asynchronous check across multiple backend instances via MongoDB
   */
  async checkRateLimitAsync({ userId, ip, hasValidCaptcha = false }) {
    if (hasValidCaptcha) {
      const key = this._getKey(userId, ip);
      this.violations.delete(key);
      try {
        await RateLimitRecord.deleteOne({ key });
      } catch (e) {
        // Fallback
      }
      return { allowed: true, retryAfterSeconds: 0, captchaRequired: false };
    }

    const key = this._getKey(userId, ip);
    const now = Date.now();

    try {
      const record = await RateLimitRecord.findOne({ key });
      if (record) {
        // Clean violations
        const recentViolations = (record.violations || []).filter(
          (d) => now - new Date(d).getTime() < this.violationWindowMs
        );
        const violationCount = recentViolations.length;
        const isCaptchaRequired = violationCount >= 2;

        let effectiveInterval = this.minIntervalMs;
        if (violationCount >= 3) {
          effectiveInterval = 15000;
        } else if (violationCount >= 2) {
          effectiveInterval = 8000;
        }

        const lastTime = record.lastSubmission ? new Date(record.lastSubmission).getTime() : 0;
        const elapsedSinceLast = now - lastTime;
        if (elapsedSinceLast < effectiveInterval) {
          const waitSeconds = Math.ceil((effectiveInterval - elapsedSinceLast) / 1000);
          await RateLimitRecord.updateOne(
            { key },
            {
              $push: { violations: new Date(now) },
              $set: { expiresAt: new Date(now + 15 * 60 * 1000) },
            }
          );
          return {
            allowed: false,
            retryAfterSeconds: waitSeconds,
            captchaRequired: recentViolations.length + 1 >= 2,
            reason: `Please wait ${waitSeconds}s before posting another comment.`,
          };
        }

        const recentHistory = (record.history || []).filter(
          (d) => now - new Date(d).getTime() < this.burstWindowMs
        );
        if (recentHistory.length >= this.burstLimit) {
          const oldestInWindow = new Date(recentHistory[0]).getTime();
          const waitSeconds = Math.ceil((this.burstWindowMs - (now - oldestInWindow)) / 1000);
          await RateLimitRecord.updateOne(
            { key },
            {
              $push: { violations: new Date(now) },
              $set: { expiresAt: new Date(now + 15 * 60 * 1000) },
            }
          );
          return {
            allowed: false,
            retryAfterSeconds: waitSeconds,
            captchaRequired: true,
            reason: `Comment rate limit reached (${this.burstLimit} comments/min). Please wait ${waitSeconds}s.`,
          };
        }

        if (isCaptchaRequired && !hasValidCaptcha) {
          return {
            allowed: false,
            retryAfterSeconds: 0,
            captchaRequired: true,
            reason: 'Verification required: Please complete the CAPTCHA to continue posting.',
          };
        }
      }
    } catch (dbErr) {
      logger.warn(`Distributed rate limiter query failed, falling back to in-memory: ${dbErr.message}`);
    }

    // Also run standard in-memory check
    return this.checkRateLimit({ userId, ip, hasValidCaptcha });
  }

  /**
   * Distributed asynchronous submission record across multiple backend instances
   */
  async recordSubmissionAsync({ userId, ip, captchaUsed = false }) {
    this.recordSubmission({ userId, ip, captchaUsed });
    const key = this._getKey(userId, ip);
    const now = new Date();
    try {
      await RateLimitRecord.findOneAndUpdate(
        { key },
        {
          $set: { lastSubmission: now, expiresAt: new Date(Date.now() + 15 * 60 * 1000) },
          $push: { history: { $each: [now], $slice: -20 } },
        },
        { upsert: true, returnDocument: 'after' }
      );
    } catch (e) {
      // In-memory already recorded
    }
  }

  /**
   * Resets all tracking state (used in testing or administrative resets)
   */
  async reset() {
    this.lastSubmission.clear();
    this.submissionHistory.clear();
    this.violations.clear();
    try {
      await RateLimitRecord.deleteMany({});
    } catch (e) {
      // Silent in test teardown
    }
  }
}

const defaultRateLimiter = new SubmissionRateLimiterService();
export default defaultRateLimiter;
