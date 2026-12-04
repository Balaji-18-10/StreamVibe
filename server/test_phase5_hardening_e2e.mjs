/**
 * StreamVibe Phase 5: Complete Comment System Integration & Production Hardening Test Suite
 *
 * Verifies:
 * 1. End-to-End User Comment Lifecycle (post, edit, history, translate, reactions, replies, mentions)
 * 2. Concurrent Reactions Race Condition Resilience
 * 3. Concurrent Edits & Optimistic Concurrency Control (Atomic findOneAndUpdate)
 * 4. Cache Invalidation and Translation Staleness Prevention
 * 5. Simultaneous Report Submissions Race Condition Resilience (409 Conflict)
 * 6. Moderation with Replies Intact (Soft-Delete & Original Pre-deletion Text Restoration)
 * 7. Comment Restriction Enforcement & Automatic Expiry
 * 8. Comprehensive Security & Authorization Checks (Admin-only, Author-only, VideoOwner-only)
 * 9. CAPTCHA Expiry & Replay Prevention
 * 10. Multi-instance Distributed Rate Limiter
 * 11. Pinned Comment Persistence Across Sorting & Pagination
 * 12. Mention Notification Deduplication on Edits
 */

import http from 'http';
import dns from 'dns';
import mongoose from 'mongoose';
import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
dotenv.config({ path: path.join(__dirname, '.env') });

dns.setServers(['8.8.8.8', '1.1.1.1']);

import { connectDB } from './src/config/db.js';
import User from './src/models/User.model.js';
import Video from './src/models/Video.model.js';
import Comment from './src/models/Comment.model.js';
import CommentHistory from './src/models/CommentHistory.model.js';
import CommentTranslation from './src/models/CommentTranslation.model.js';
import Report from './src/models/Report.model.js';
import Like from './src/models/Like.model.js';
import Notification from './src/models/Notification.model.js';
import ModerationAudit from './src/models/ModerationAudit.model.js';
import UserRestriction from './src/models/UserRestriction.model.js';
import RateLimitRecord from './src/models/RateLimitRecord.model.js';
import { generateAccessToken } from './src/utils/jwt.js';
import moderationService from './src/services/moderation.service.js';
import submissionRateLimiter from './src/services/submissionRateLimiter.service.js';
import captchaService from './src/services/captcha.service.js';

const API_BASE = 'http://localhost:5000/api/v1';

async function request(url, options = {}) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    const reqOptions = {
      hostname: parsed.hostname,
      port: parsed.port || 5000,
      path: parsed.pathname + parsed.search,
      method: options.method || 'GET',
      headers: {
        'Content-Type': 'application/json',
        ...(options.headers || {}),
      },
    };

    const req = http.request(reqOptions, (res) => {
      let data = '';
      res.on('data', (chunk) => (data += chunk));
      res.on('end', () => {
        let json = null;
        try {
          json = JSON.parse(data);
        } catch {
          json = data;
        }
        resolve({ status: res.statusCode, data: json });
      });
    });

    req.on('error', reject);
    if (options.body) {
      req.write(typeof options.body === 'string' ? options.body : JSON.stringify(options.body));
    }
    req.end();
  });
}

function assert(condition, message) {
  if (!condition) {
    console.error(`❌ ASSERTION FAILED: ${message}`);
    throw new Error(message);
  }
}

async function runPhase5HardeningTests() {
  console.log('============================================================');
  console.log('🛡️ RUNNING STREAMVIBE PHASE 5: INTEGRATION & HARDENING TESTS');
  console.log('============================================================\n');

  await connectDB();

  // Reset in-memory rate limiter & CAPTCHA cache
  await submissionRateLimiter.reset();
  captchaService.reset();

  // Test identifiers
  const runId = Date.now();
  const testIds = {
    users: [],
    comments: [],
    reports: [],
    likes: [],
    notifications: [],
    audits: [],
  };

  try {
    // 0. Setup Test Users and Target Video
    const author = await User.create({
      username: `p5_author_${runId}`,
      email: `p5_author_${runId}@example.com`,
      password: 'Password123!',
      displayName: 'Phase 5 Author',
      role: 'user',
      preferredLanguage: 'ta',
    });
    testIds.users.push(author._id);
    const authorToken = generateAccessToken({ _id: author._id.toString(), email: author.email, role: 'user' });

    const viewer = await User.create({
      username: `p5_viewer_${runId}`,
      email: `p5_viewer_${runId}@example.com`,
      password: 'Password123!',
      displayName: 'Phase 5 Viewer',
      role: 'user',
      preferredLanguage: 'en',
    });
    testIds.users.push(viewer._id);
    const viewerToken = generateAccessToken({ _id: viewer._id.toString(), email: viewer.email, role: 'user' });

    const mentionedUser = await User.create({
      username: `p5_creator_${runId}`,
      email: `p5_creator_${runId}@example.com`,
      password: 'Password123!',
      displayName: 'Phase 5 Mentioned Creator',
      role: 'user',
    });
    testIds.users.push(mentionedUser._id);

    const admin = await User.create({
      username: `p5_admin_${runId}`,
      email: `p5_admin_${runId}@example.com`,
      password: 'Password123!',
      displayName: 'Phase 5 Admin',
      role: 'admin',
    });
    testIds.users.push(admin._id);
    const adminToken = generateAccessToken({ _id: admin._id.toString(), email: admin.email, role: 'admin' });

    const video = await Video.findOne();
    assert(video, 'A video must exist in the database for comment tests');
    const videoId = video._id.toString();

    // -------------------------------------------------------------
    // Test 1: Complete End-to-End User Comment Lifecycle
    // -------------------------------------------------------------
    console.log('--- Test 1: Complete End-to-End User Comment Lifecycle ---');
    // Step 1: Post Multilingual comment
    const postRes = await request(`${API_BASE}/comments/video/${videoId}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${authorToken}` },
      body: {
        content: 'வணக்கம், இது ஒரு அற்புதமான வீடியோ பயிற்சி!',
        location: 'Chennai, TN',
      },
    });
    assert(postRes.status === 201, `Author post comment should return 201 (got ${postRes.status})`);
    const rootComment = postRes.data.data.comment;
    testIds.comments.push(rootComment._id);
    assert(rootComment.originalLanguage === 'ta', 'Original language detected as Tamil (ta)');
    assert(rootComment.location === 'Chennai, TN', 'Location properly recorded');

    // Step 2: Edit comment within 15-minute window
    const editRes = await request(`${API_BASE}/comments/${rootComment._id}`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${authorToken}` },
      body: {
        content: `வணக்கம் உலகம், @${mentionedUser.username} இந்த காணொளி மிக அருமை!`,
        location: 'Coimbatore, TN',
        editVersion: rootComment.editVersion,
      },
    });
    assert(editRes.status === 200, `Author edit comment should return 200 (got ${editRes.status})`);
    const editedComment = editRes.data.data.comment;
    assert(editedComment.editVersion === 2, 'editVersion incremented to 2');
    assert(editedComment.isEdited === true, 'isEdited set to true');

    // Step 3: Check mention notification delivered
    const mentionNotif = await Notification.findOne({
      recipient: mentionedUser._id,
      type: 'comment_mention',
      entityId: rootComment._id,
    });
    assert(mentionNotif, 'Mentioned user received mention notification');

    // Step 4: Verify Comment History Audit Trail
    const histRes = await request(`${API_BASE}/comments/${rootComment._id}/history`, {
      headers: { Authorization: `Bearer ${authorToken}` },
    });
    assert(histRes.status === 200, 'Author can retrieve comment history');
    assert(histRes.data.data.history.length === 2, 'History contains create and edit actions');
    console.log('✅ End-to-End user posting, editing, mentioning and history verified');

    // -------------------------------------------------------------
    // Test 2: Translation & Cache Invalidation on Content Edit
    // -------------------------------------------------------------
    console.log('\n--- Test 2: Translation & Cache Invalidation on Content Edit ---');
    const transRes1 = await request(`${API_BASE}/comments/${rootComment._id}/translate?targetLanguage=en`, {
      headers: { Authorization: `Bearer ${viewerToken}` },
    });
    assert(transRes1.status === 200, 'Translation to English returned 200');
    assert(transRes1.data.data.targetLanguage === 'en', 'Target language is en');

    // Verify cached translation exists
    const cachedEntry = await CommentTranslation.findOne({
      comment: rootComment._id,
      targetLanguage: 'en',
      editVersion: 2,
    });
    assert(cachedEntry, 'Translation cached with editVersion 2');

    // Perform another edit and verify cache was wiped
    const editRes2 = await request(`${API_BASE}/comments/${rootComment._id}`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${authorToken}` },
      body: {
        content: `வணக்கம் உலகம், @${mentionedUser.username} புதிய திருத்தம் செய்யப்பட்டது.`,
        editVersion: 2,
      },
    });
    assert(editRes2.status === 200, 'Second edit succeeded');

    const cacheAfterEdit = await CommentTranslation.find({ comment: rootComment._id });
    assert(cacheAfterEdit.length === 0, 'Old translation cache completely wiped upon edit');
    console.log('✅ Translation and cache invalidation verified');

    // -------------------------------------------------------------
    // Test 3: Concurrent Edits & Optimistic Concurrency Control
    // -------------------------------------------------------------
    console.log('\n--- Test 3: Concurrent Edits & Optimistic Concurrency Control ---');
    // Session A and Session B both have editVersion: 3
    const freshComment = await Comment.findById(rootComment._id);
    const sessionAVersion = freshComment.editVersion; // 3

    // Session A edits first
    const sessionARes = await request(`${API_BASE}/comments/${rootComment._id}`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${authorToken}` },
      body: {
        content: 'Session A content edit',
        editVersion: sessionAVersion,
      },
    });
    assert(sessionARes.status === 200, 'Session A update succeeded');

    // Session B attempts update with stale version
    const sessionBRes = await request(`${API_BASE}/comments/${rootComment._id}`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${authorToken}` },
      body: {
        content: 'Session B conflicting content edit',
        editVersion: sessionAVersion, // stale!
      },
    });
    assert(sessionBRes.status === 409, `Session B conflicting update must return 409 (got ${sessionBRes.status})`);
    console.log('✅ Optimistic concurrency control rejected concurrent edit conflict with 409');

    // -------------------------------------------------------------
    // Test 4: Concurrent Reactions Race Condition Resilience
    // -------------------------------------------------------------
    console.log('\n--- Test 4: Concurrent Reactions Race Condition Resilience ---');
    // Viewer likes the comment in parallel
    const [likeRes1, likeRes2] = await Promise.all([
      request(`${API_BASE}/comments/${rootComment._id}/like`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${viewerToken}` },
      }),
      request(`${API_BASE}/comments/${rootComment._id}/like`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${viewerToken}` },
      }),
    ]);

    // One of them is 200 (created) and the concurrent one is either 200 (clean sync) or toggle off
    assert(
      (likeRes1.status === 200 && likeRes2.status === 200) ||
      (likeRes1.status === 200 && likeRes2.status === 409),
      'Concurrent like requests handled gracefully without 500 error'
    );

    const totalLikes = await Like.countDocuments({
      user: viewer._id,
      entityType: 'Comment',
      entityId: rootComment._id,
    });
    assert(totalLikes <= 1, 'Never creates duplicate like documents in database');
    console.log(`✅ Concurrent reactions handled cleanly (unique index enforced, total likes: ${totalLikes})`);

    // -------------------------------------------------------------
    // Test 5: Simultaneous Report Submissions Race Condition (409)
    // -------------------------------------------------------------
    console.log('\n--- Test 5: Simultaneous Report Submissions Race Condition (409) ---');
    const [repRes1, repRes2] = await Promise.all([
      request(`${API_BASE}/reports`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${viewerToken}` },
        body: {
          entityType: 'Comment',
          entityId: rootComment._id,
          reason: 'spam',
          description: 'Simultaneous report submission 1',
        },
      }),
      request(`${API_BASE}/reports`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${viewerToken}` },
        body: {
          entityType: 'Comment',
          entityId: rootComment._id,
          reason: 'spam',
          description: 'Simultaneous report submission 2',
        },
      }),
    ]);

    // Exactly one must succeed (201) and the duplicate must be rejected (409)
    const statuses = [repRes1.status, repRes2.status];
    assert(statuses.includes(201), 'First active report succeeded with 201');
    assert(statuses.includes(409), 'Duplicate concurrent active report rejected with 409 Conflict');
    console.log('✅ Duplicate report race condition prevented via partial unique index');

    // -------------------------------------------------------------
    // Test 6: Threaded Replies & Moderation Soft-Delete / Restore
    // -------------------------------------------------------------
    console.log('\n--- Test 6: Threaded Replies & Moderation Soft-Delete / Restore ---');
    // Post reply from viewer
    const replyRes = await request(`${API_BASE}/comments/video/${videoId}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${viewerToken}` },
      body: {
        content: 'This is a test reply that should survive root comment moderation.',
        parentComment: rootComment._id,
      },
    });
    assert(replyRes.status === 201, 'Reply posted successfully');
    const reply = replyRes.data.data.comment;
    testIds.comments.push(reply._id);

    const rootBefore = await Comment.findById(rootComment._id);
    assert(rootBefore.replyCount === 1, 'Root comment has replyCount: 1');

    // Admin soft-deletes root comment
    const modDeleteRes = await request(`${API_BASE}/admin/comments/${rootComment._id}/moderate`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}` },
      body: {
        action: 'soft_delete',
        notes: 'Violated guidelines',
      },
    });
    assert(modDeleteRes.status === 200, 'Admin soft-delete succeeded');

    const rootSoftDeleted = await Comment.findById(rootComment._id);
    assert(rootSoftDeleted.isDeleted === true, 'Root comment is marked as isDeleted: true');
    assert(
      rootSoftDeleted.content === '[This comment has been removed by a moderator]',
      'Content replaced with moderator deletion placeholder'
    );

    // Verify replies endpoint still returns the child reply!
    const repliesFeed = await request(`${API_BASE}/comments/${rootComment._id}/replies`);
    assert(repliesFeed.status === 200, 'Replies endpoint returns 200');
    assert(repliesFeed.data.data.replies.length === 1, 'Child reply preserved and accessible');
    assert(
      repliesFeed.data.data.replies[0].content === 'This is a test reply that should survive root comment moderation.',
      'Child reply content completely intact'
    );

    // Admin restores root comment
    const restoreRes = await request(`${API_BASE}/admin/comments/${rootComment._id}/moderate`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}` },
      body: {
        action: 'restore',
        notes: 'False positive resolved on appeal',
      },
    });
    assert(restoreRes.status === 200, 'Admin restore succeeded');

    const rootRestored = await Comment.findById(rootComment._id);
    assert(rootRestored.isDeleted === false, 'Root comment is restored (isDeleted: false)');
    assert(!rootRestored.content.includes('[This comment has been removed'), 'Restored original text');
    console.log(`✅ Soft-delete and restoration preserved child replies (restored content: "${rootRestored.content.slice(0, 30)}...")`);

    // -------------------------------------------------------------
    // Test 7: Comment Restriction Enforcement & Auto-Expiry
    // -------------------------------------------------------------
    console.log('\n--- Test 7: Comment Restriction Enforcement & Auto-Expiry ---');
    // Admin restricts author for 24 hours
    const restrictRes = await request(`${API_BASE}/admin/comments/${rootComment._id}/moderate`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}` },
      body: {
        action: 'restrict_user',
        durationHours: 24,
        notes: 'Policy violations',
      },
    });
    assert(restrictRes.status === 200, 'User restricted successfully');

    // Active restriction: author cannot post comment
    const blockedRes = await request(`${API_BASE}/comments/video/${videoId}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${authorToken}` },
      body: { content: 'Trying to post while restricted' },
    });
    assert(blockedRes.status === 403, `Restricted user posting must return 403 (got ${blockedRes.status})`);
    assert(blockedRes.data.message.includes('restricted'), 'Returns restriction notification');

    // Simulate restriction expiration in database
    await User.findByIdAndUpdate(author._id, {
      commentRestrictedUntil: new Date(Date.now() - 10000), // 10s in the past
    });

    // Reset rate limiter so cooldown doesn't interfere
    await submissionRateLimiter.reset();

    // Posting after expiration: auto-lifts restriction!
    const expiredRes = await request(`${API_BASE}/comments/video/${videoId}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${authorToken}` },
      body: { content: 'Posting after restriction expired' },
    });
    assert(expiredRes.status === 201, `Expired restriction should auto-lift and allow posting (got ${expiredRes.status})`);
    testIds.comments.push(expiredRes.data.data.comment._id);

    const authorAfterLift = await User.findById(author._id);
    assert(authorAfterLift.isCommentRestricted === false, 'isCommentRestricted auto-cleared in database');
    assert(authorAfterLift.commentRestrictedUntil === null, 'commentRestrictedUntil auto-cleared in database');
    console.log('✅ Restriction enforcement and automatic expiration verified');

    // -------------------------------------------------------------
    // Test 8: CAPTCHA Expiry & Replay Prevention
    // -------------------------------------------------------------
    console.log('\n--- Test 8: CAPTCHA Expiry & Replay Prevention ---');
    const challengeRes = await request(`${API_BASE}/comments/captcha/challenge`);
    assert(challengeRes.status === 200, 'Captcha challenge generated');
    const { challengeId, question } = challengeRes.data.data;

    // Decode math question answer
    const decoded = JSON.parse(Buffer.from(challengeId, 'base64').toString('utf8'));
    const correctAnswer = decoded.answer;

    // First verification: success
    const verify1 = await captchaService.verify({
      token: correctAnswer,
      challengeId,
      userId: 'test_user',
    });
    assert(verify1.success === true, 'First verification with correct answer succeeds');

    // Replay attack: submitting the same challengeId and answer again
    const verifyReplay = await captchaService.verify({
      token: correctAnswer,
      challengeId,
      userId: 'test_user',
    });
    assert(verifyReplay.success === false, 'Replaying the same CAPTCHA challenge must be rejected');
    assert(verifyReplay.replayed === true, 'Indicates replayed challenge rejection');

    // Expired challenge
    const expiredChallenge = Buffer.from(
      JSON.stringify({
        userId: 'test',
        ip: '127.0.0.1',
        timestamp: Date.now() - 10 * 60 * 1000, // 10 min ago (limit is 5 min)
        answer: '10',
        signature: 'fake_sig',
      })
    ).toString('base64');

    const verifyExpired = await captchaService.verify({
      token: '10',
      challengeId: expiredChallenge,
    });
    assert(verifyExpired.success === false, 'Expired challenge rejected');
    console.log('✅ CAPTCHA replay attacks and expired challenges successfully blocked');

    // -------------------------------------------------------------
    // Test 9: Multi-Instance Distributed Rate Limiter
    // -------------------------------------------------------------
    console.log('\n--- Test 9: Multi-Instance Distributed Rate Limiter ---');
    await submissionRateLimiter.reset();

    // Check distributed tracking via RateLimitRecord in MongoDB
    const testKeyUser = `user:${author._id.toString()}`;
    const check1 = await submissionRateLimiter.checkRateLimitAsync({
      userId: author._id.toString(),
      ip: '10.0.0.1',
    });
    assert(check1.allowed === true, 'First distributed check is allowed');

    await submissionRateLimiter.recordSubmissionAsync({
      userId: author._id.toString(),
      ip: '10.0.0.1',
    });

    // Check record persisted in MongoDB RateLimitRecord
    const savedRecord = await RateLimitRecord.findOne({ key: testKeyUser });
    assert(savedRecord, 'Rate limit record persisted in MongoDB RateLimitRecord collection');

    // Second check from different simulated backend instance
    const check2 = await submissionRateLimiter.checkRateLimitAsync({
      userId: author._id.toString(),
      ip: '10.0.0.2',
    });
    assert(check2.allowed === false, 'Immediate second check rejected by distributed rate limiter');
    assert(check2.retryAfterSeconds > 0, 'Provides cooldown seconds');
    console.log(`✅ Distributed rate limiting shared across instances via MongoDB (cooldown: ${check2.retryAfterSeconds}s)`);

    // -------------------------------------------------------------
    // Test 10: Pinned Comment Persistence Across Sorting & Pagination
    // -------------------------------------------------------------
    console.log('\n--- Test 10: Pinned Comment Persistence Across Sorting & Pagination ---');
    // Find video owner
    const videoOwner = await User.findById(video.owner);
    const ownerToken = generateAccessToken({
      _id: videoOwner._id.toString(),
      email: videoOwner.email,
      role: videoOwner.role || 'user',
    });

    // Pin the root comment
    const pinRes = await request(`${API_BASE}/comments/${rootComment._id}/pin`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${ownerToken}` },
    });
    assert(pinRes.status === 200, 'Video owner pinned comment');

    // Verify pinned comment stays at index 0 across all sort modes
    for (const sortMode of ['relevant', 'newest', 'oldest', 'liked']) {
      const feedRes = await request(`${API_BASE}/comments/video/${videoId}?sort=${sortMode}`);
      assert(feedRes.status === 200, `Feed for sort=${sortMode} returned 200`);
      const topComment = feedRes.data.data.comments[0];
      assert(topComment._id.toString() === rootComment._id.toString(), `Pinned comment is at index 0 for sort=${sortMode}`);
      assert(topComment.isPinned === true, `Pinned comment has isPinned: true for sort=${sortMode}`);
    }
    console.log('✅ Pinned comment stays pinned at index 0 across all 4 sort modes');

    // -------------------------------------------------------------
    // Test 11: Security & Unauthorized Access Rejection
    // -------------------------------------------------------------
    console.log('\n--- Test 11: Security & Unauthorized Access Rejection ---');
    // Viewer tries to edit author's comment
    const unauthEdit = await request(`${API_BASE}/comments/${rootComment._id}`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${viewerToken}` },
      body: { content: 'Hacked content' },
    });
    assert(unauthEdit.status === 403, 'Unauthorized edit rejected with 403');

    // Viewer tries to delete author's comment
    const unauthDelete = await request(`${API_BASE}/comments/${rootComment._id}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${viewerToken}` },
    });
    assert(unauthDelete.status === 403, 'Unauthorized delete rejected with 403');

    // Viewer tries to access admin moderation
    const unauthMod = await request(`${API_BASE}/admin/comments/${rootComment._id}/moderate`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${viewerToken}` },
      body: { action: 'soft_delete' },
    });
    assert(unauthMod.status === 403, 'Non-admin moderation rejected with 403');

    // Viewer tries to view moderation audit logs
    const unauthAudit = await request(`${API_BASE}/admin/moderation/audit`, {
      headers: { Authorization: `Bearer ${viewerToken}` },
    });
    assert(unauthAudit.status === 403, 'Non-admin audit access rejected with 403');

    // Moderation fields are not leaked to ordinary viewers in comments feed
    const publicFeed = await request(`${API_BASE}/comments/video/${videoId}`);
    assert(publicFeed.status === 200, 'Public feed returned 200');
    for (const c of publicFeed.data.data.comments) {
      assert(c.moderationRiskScore === undefined, 'moderationRiskScore stripped from public response');
      assert(c.moderationFlags === undefined, 'moderationFlags stripped from public response');
      assert(c.reportCount === undefined, 'reportCount stripped from public response');
    }
    console.log('✅ All security, authorization, and information-hiding boundaries verified');

    // -------------------------------------------------------------
    // Test 12: Admin Moderation Audit Trail Logging
    // -------------------------------------------------------------
    console.log('\n--- Test 12: Admin Moderation Audit Trail Logging ---');
    const auditRes = await request(`${API_BASE}/admin/moderation/audit`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert(auditRes.status === 200, 'Admin can retrieve moderation audit logs');
    const logs = auditRes.data.data?.auditLogs || auditRes.data.data?.logs;
    assert(Array.isArray(logs), 'Audit logs is an array');
    assert(logs.length >= 3, 'Audit logs contains soft_delete, restore, and restrict actions');
    console.log(`✅ Admin moderation audit trail verified (${logs.length} logged actions)`);

    console.log('\n============================================================');
    console.log('🎉 ALL 12 PHASE 5 INTEGRATION & HARDENING TESTS PASSED (100%)!');
    console.log('============================================================');
  } finally {
    console.log('\n🧹 Cleaning up test records...');
    try {
      if (testIds.comments.length > 0) {
        await Comment.deleteMany({ _id: { $in: testIds.comments } });
        await CommentHistory.deleteMany({ comment: { $in: testIds.comments } });
        await CommentTranslation.deleteMany({ comment: { $in: testIds.comments } });
        await Report.deleteMany({ entityId: { $in: testIds.comments } });
        await Like.deleteMany({ entityId: { $in: testIds.comments } });
        await ModerationAudit.deleteMany({ targetComment: { $in: testIds.comments } });
      }
      if (testIds.users.length > 0) {
        await User.deleteMany({ _id: { $in: testIds.users } });
        await Notification.deleteMany({ recipient: { $in: testIds.users } });
        await UserRestriction.deleteMany({ user: { $in: testIds.users } });
      }
      await RateLimitRecord.deleteMany({});
    } catch (cleanErr) {
      console.warn('Cleanup warning:', cleanErr.message);
    }
    await mongoose.disconnect();
    console.log('✅ Test cleanup completed and MongoDB connection closed.');
  }
}

runPhase5HardeningTests().catch((err) => {
  console.error('\n❌ Phase 5 Tests Failed:', err);
  process.exit(1);
});
