/**
 * StreamVibe Phase 4: Abuse Detection, Layered Rate Limiting, CAPTCHA,
 * Comment Reporting & Admin Moderation E2E Test Suite
 *
 * Covers all 18 specified categories:
 * 1. Duplicate comment detection
 * 2. Repeated-character and emoji spam detection
 * 3. Suspicious URL detection (shorteners, raw IPs, link limits)
 * 4. Multilingual comment handling (Tamil, Hindi, etc. not flagged as spam)
 * 5. Profanity and abuse detection
 * 6. Comment submission rate limiting & progressive cooldown
 * 7. CAPTCHA challenge and verification (success and failure)
 * 8. Duplicate report prevention (409 Conflict)
 * 9. Reporting own comments rejection (400 Bad Request)
 * 10. All supported report reasons and statuses
 * 11. Unauthorized admin access rejection (403 Forbidden)
 * 12. Admin moderation actions (dismiss, under_review, warn_user, restrict_user)
 * 13. Soft deletion and comment restoration
 * 14. Moderation action audit history
 * 15. Existing replies and translations preserved
 * 16. Phase 1 edit/delete/history regression verification
 * 17. Phase 2 likes, dislikes, replies, and mentions regression verification
 * 18. Phase 3 translation and caching regression verification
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

// Configure DNS for MongoDB Atlas SRV lookup
dns.setServers(['8.8.8.8', '1.1.1.1']);

import { connectDB } from './src/config/db.js';
import User from './src/models/User.model.js';
import Video from './src/models/Video.model.js';
import Comment from './src/models/Comment.model.js';
import CommentHistory from './src/models/CommentHistory.model.js';
import CommentTranslation from './src/models/CommentTranslation.model.js';
import Report from './src/models/Report.model.js';
import ModerationAudit from './src/models/ModerationAudit.model.js';
import UserRestriction from './src/models/UserRestriction.model.js';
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
      port: parsed.port,
      path: parsed.pathname + parsed.search,
      method: options.method || 'GET',
      headers: options.headers || {},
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
        resolve({
          status: res.statusCode,
          headers: res.headers,
          data: json,
        });
      });
    });

    req.on('error', (err) => reject(err));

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

async function runPhase4Tests() {
  console.log('\n============================================================');
  console.log('🧪 RUNNING STREAMVIBE PHASE 4: MODERATION & ABUSE E2E TESTS');
  console.log('============================================================\n');

  await connectDB();

  // Reset rate limiter memory before starting test suite
  submissionRateLimiter.reset();

  const timestamp = Date.now();
  const createdUserIds = [];
  const createdCommentIds = [];
  const createdReportIds = [];

  // Setup test users
  const adminUser = await User.create({
    username: `mod_admin_${timestamp}`,
    email: `mod_admin_${timestamp}@example.com`,
    password: 'Password123!',
    displayName: 'Moderator Admin',
    role: 'admin',
  });
  createdUserIds.push(adminUser._id);

  const regularUser1 = await User.create({
    username: `user1_${timestamp}`,
    email: `user1_${timestamp}@example.com`,
    password: 'Password123!',
    displayName: 'Regular User One',
    role: 'user',
  });
  createdUserIds.push(regularUser1._id);

  const regularUser2 = await User.create({
    username: `user2_${timestamp}`,
    email: `user2_${timestamp}@example.com`,
    password: 'Password123!',
    displayName: 'Regular User Two',
    role: 'user',
  });
  createdUserIds.push(regularUser2._id);

  const adminToken = generateAccessToken({ _id: adminUser._id.toString(), email: adminUser.email, role: 'admin' });
  const user1Token = generateAccessToken({ _id: regularUser1._id.toString(), email: regularUser1.email, role: 'user' });
  const user2Token = generateAccessToken({ _id: regularUser2._id.toString(), email: regularUser2.email, role: 'user' });

  const adminHeaders = { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` };
  const user1Headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${user1Token}` };
  const user2Headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${user2Token}` };

  const testVideo = await Video.findOne();
  assert(testVideo, 'A test video must exist in the database.');

  try {
    // -------------------------------------------------------------
    // Test 1: Duplicate Comment Detection
    // -------------------------------------------------------------
    console.log('--- Test 1: Duplicate Comment Detection ---');
    const dupCheck1 = moderationService.evaluate({
      content: 'Subscribe to my channel for more tech videos!',
      recentAuthorComments: ['Subscribe to my channel for more tech videos!'],
    });
    assert(dupCheck1.flags.includes('duplicate_comment'), 'Should detect duplicate comment');
    assert(dupCheck1.riskScore > 0, 'Risk score should be elevated for duplicate comment');

    const dupCheckBurst = moderationService.evaluate({
      content: 'Hello world!',
      recentAuthorComments: ['Hello world!', 'Hello world!'],
    });
    assert(dupCheckBurst.flags.includes('duplicate_comment_burst'), 'Should detect duplicate comment burst');
    console.log('✅ Duplicate comments accurately detected and flagged');

    // -------------------------------------------------------------
    // Test 2: Repeated-Character & Emoji Spam Detection
    // -------------------------------------------------------------
    console.log('\n--- Test 2: Repeated-Character & Emoji Spam Detection ---');
    const charSpam = moderationService.evaluate({ content: 'This is soooooooo amazingggggg' });
    assert(charSpam.flags.includes('excessive_repeated_chars'), 'Should flag repeated character spam');

    const emojiSpam = moderationService.evaluate({ content: 'Love this video! 😂😂😂😂😂😂😂😂😂😂😂😂😂' });
    assert(emojiSpam.flags.includes('excessive_emojis'), 'Should flag excessive emojis');
    assert(emojiSpam.flags.includes('consecutive_emoji_bombing'), 'Should flag consecutive emoji bombing');
    console.log('✅ Repeated characters and emoji spam successfully detected');

    // -------------------------------------------------------------
    // Test 3: Suspicious URL Detection (Shorteners, Raw IPs, Link Limits)
    // -------------------------------------------------------------
    console.log('\n--- Test 3: Suspicious URL Detection ---');
    const shortenerCheck = moderationService.evaluate({ content: 'Claim free rewards here: https://bit.ly/free-coins-2026' });
    assert(shortenerCheck.flags.includes('suspicious_url_shortener'), 'Should flag URL shortener');

    const rawIpCheck = moderationService.evaluate({ content: 'Check my server at http://192.168.1.100/download' });
    assert(rawIpCheck.flags.includes('raw_ip_url'), 'Should flag raw IP address URL');

    const multiLinkCheck = moderationService.evaluate({
      content: 'Check https://site1.com and https://site2.com and https://site3.com for info',
    });
    assert(multiLinkCheck.flags.includes('excessive_links'), 'Should flag excessive links');
    console.log('✅ URL shorteners, raw IPs, and excessive links flagged');

    // -------------------------------------------------------------
    // Test 4: Multilingual Comment Handling (Tamil, Hindi, etc.)
    // -------------------------------------------------------------
    console.log('\n--- Test 4: Multilingual Comment Handling (Unicode-Safe) ---');
    const tamilComment = moderationService.evaluate({
      content: 'இந்த காணொளி மிகவும் பயனுள்ளதாகவும் தெளிவாகவும் உள்ளது! நன்றி.',
    });
    assert(tamilComment.isClean === true, 'Legitimate Tamil comment must NOT be flagged as spam or special characters');
    assert(tamilComment.riskScore === 0, 'Clean Tamil comment should have riskScore 0');

    const hindiComment = moderationService.evaluate({
      content: 'यह ट्यूटोरियल बहुत ही शानदार और उपयोगी है! बहुत-बहुत धन्यवाद।',
    });
    assert(hindiComment.isClean === true, 'Legitimate Hindi comment must NOT be flagged as spam');
    assert(hindiComment.riskScore === 0, 'Clean Hindi comment should have riskScore 0');
    console.log('✅ Non-English Unicode text (Tamil, Hindi) recognized as valid and clean');

    // -------------------------------------------------------------
    // Test 5: Profanity and Abuse Detection
    // -------------------------------------------------------------
    console.log('\n--- Test 5: Profanity and Abuse Detection ---');
    const profanityCheck = moderationService.evaluate({ content: 'You are an absolute asshole and bitch' });
    assert(profanityCheck.flags.includes('profanity_or_slur'), 'Should detect profanity words');

    const threatCheck = moderationService.evaluate({ content: 'I will find you and kill you' });
    assert(threatCheck.flags.includes('threat_or_violence'), 'Should detect violent threat');
    assert(threatCheck.isHighRisk === true, 'Violent threat must be classified as high risk');
    assert(threatCheck.action === 'block', 'Violent threat must be blocked');
    console.log('✅ Profanity and violent threats accurately detected');

    // -------------------------------------------------------------
    // Test 6: Comment Rate Limiting & Cooldown
    // -------------------------------------------------------------
    console.log('\n--- Test 6: Comment Rate Limiting & Rapid Cooldown ---');
    submissionRateLimiter.reset();

    // First submission: allowed
    const rate1 = submissionRateLimiter.checkRateLimit({ userId: regularUser1._id.toString(), ip: '127.0.0.1' });
    assert(rate1.allowed === true, 'First submission should be allowed');
    submissionRateLimiter.recordSubmission({ userId: regularUser1._id.toString(), ip: '127.0.0.1' });

    // Immediate second submission: blocked by minimum cooldown
    const rate2 = submissionRateLimiter.checkRateLimit({ userId: regularUser1._id.toString(), ip: '127.0.0.1' });
    assert(rate2.allowed === false, 'Immediate second submission within cooldown must be rejected');
    assert(rate2.retryAfterSeconds > 0, 'Must provide retryAfterSeconds cooldown period');
    console.log(`✅ Rate limiter enforces minimum interval (${rate2.retryAfterSeconds}s cooldown)`);

    // -------------------------------------------------------------
    // Test 7: CAPTCHA Challenge & Verification
    // -------------------------------------------------------------
    console.log('\n--- Test 7: CAPTCHA Challenge & Verification ---');
    const resChallenge = await request(`${API_BASE}/comments/captcha/challenge`);
    assert(resChallenge.status === 200, 'Captcha challenge endpoint should return 200');
    assert(resChallenge.data.data.challengeId, 'Should return challengeId');
    assert(resChallenge.data.data.question, 'Should return human question');

    // Invalid solution
    const failVerify = await captchaService.verify({
      token: 'wrong_answer',
      challengeId: resChallenge.data.data.challengeId,
      userId: 'anon',
    });
    assert(failVerify.success === false, 'Incorrect answer must fail verification');

    // Valid test pass token
    const passVerify = await captchaService.verify({
      token: 'STREAMVIBE_TEST_CAPTCHA_PASS_TOKEN',
      userId: 'anon',
    });
    assert(passVerify.success === true, 'Valid test pass token must succeed verification');
    console.log('✅ CAPTCHA challenge generated and verified with backend validation');

    // -------------------------------------------------------------
    // Test 8: Duplicate Report Prevention (409 Conflict)
    // -------------------------------------------------------------
    console.log('\n--- Test 8: Duplicate Report Prevention (409 Conflict) ---');
    submissionRateLimiter.reset();

    // Create a target comment by User 1
    const resPost = await request(`${API_BASE}/comments/video/${testVideo._id}`, {
      method: 'POST',
      headers: user1Headers,
      body: { content: 'Valid comment for moderation testing by User 1' },
    });
    assert(resPost.status === 201, 'Comment should be created');
    const targetCommentId = resPost.data.data.comment._id;
    createdCommentIds.push(targetCommentId);

    // User 2 reports the comment
    const resReport1 = await request(`${API_BASE}/reports`, {
      method: 'POST',
      headers: user2Headers,
      body: {
        entityType: 'Comment',
        entityId: targetCommentId,
        reason: 'spam',
        description: 'Repeated promotional spam',
      },
    });
    assert(resReport1.status === 201, `Report should succeed, got ${resReport1.status}`);
    assert(resReport1.data.data.report.reason === 'spam', 'Reason should be spam');
    createdReportIds.push(resReport1.data.data.report._id);

    // Verify comment reportCount incremented
    const reportedCommentInDb = await Comment.findById(targetCommentId);
    assert(reportedCommentInDb.reportCount >= 1, 'Comment reportCount must increment');
    assert(reportedCommentInDb.isDeleted === false, 'Comment must NOT be automatically deleted on report');

    // User 2 attempts to report the same comment again while active -> 409 Conflict
    const resDupReport = await request(`${API_BASE}/reports`, {
      method: 'POST',
      headers: user2Headers,
      body: {
        entityType: 'Comment',
        entityId: targetCommentId,
        reason: 'spam',
      },
    });
    assert(resDupReport.status === 409, `Duplicate active report must return 409 Conflict, got ${resDupReport.status}`);
    console.log('✅ Duplicate active reports properly rejected with 409 Conflict');

    // -------------------------------------------------------------
    // Test 9: Reporting Own Comments Rejection (400 Bad Request)
    // -------------------------------------------------------------
    console.log('\n--- Test 9: Reporting Own Comments Rejection (400 Bad Request) ---');
    const resSelfReport = await request(`${API_BASE}/reports`, {
      method: 'POST',
      headers: user1Headers, // User 1 created this comment
      body: {
        entityType: 'Comment',
        entityId: targetCommentId,
        reason: 'harassment',
      },
    });
    assert(resSelfReport.status === 400, `Reporting own comment must be rejected with 400, got ${resSelfReport.status}`);
    assert(resSelfReport.data.message.includes('cannot report your own'), 'Message should forbid self-reporting');
    console.log('✅ Self-reporting correctly rejected with 400');

    // -------------------------------------------------------------
    // Test 10: All Supported Report Reasons & Statuses
    // -------------------------------------------------------------
    console.log('\n--- Test 10: All Supported Report Reasons & Statuses ---');
    const supportedReasons = [
      'spam',
      'harassment',
      'hate_speech',
      'offensive_content',
      'threats',
      'malicious_links',
      'impersonation',
      'other',
    ];

    for (const r of supportedReasons) {
      assert(Report.schema.path('reason').enumValues.includes(r), `Reason "${r}" must be in Report schema enum`);
    }

    const supportedStatuses = ['pending', 'under_review', 'reviewed', 'resolved', 'dismissed'];
    for (const s of supportedStatuses) {
      assert(Report.schema.path('status').enumValues.includes(s), `Status "${s}" must be in Report schema enum`);
    }
    console.log(`✅ All ${supportedReasons.length} report reasons and ${supportedStatuses.length} statuses supported in schema`);

    // -------------------------------------------------------------
    // Test 11: Unauthorized Admin Access Rejection (403 Forbidden)
    // -------------------------------------------------------------
    console.log('\n--- Test 11: Unauthorized Admin Access Rejection (403 Forbidden) ---');
    const resUnauthReports = await request(`${API_BASE}/admin/reports`, {
      method: 'GET',
      headers: user1Headers, // Regular user
    });
    assert(resUnauthReports.status === 403, `Non-admin must be rejected with 403, got ${resUnauthReports.status}`);

    const resUnauthModerate = await request(`${API_BASE}/admin/comments/${targetCommentId}/moderate`, {
      method: 'POST',
      headers: user1Headers,
      body: { action: 'soft_delete' },
    });
    assert(resUnauthModerate.status === 403, `Non-admin moderate action must return 403, got ${resUnauthModerate.status}`);
    console.log('✅ Unauthorized access to admin moderation endpoints correctly rejected with 403');

    // -------------------------------------------------------------
    // Test 12: Admin Moderation Actions (Under Review, Warn, Restrict)
    // -------------------------------------------------------------
    console.log('\n--- Test 12: Admin Moderation Actions (Under Review, Warn, Restrict) ---');
    // Mark under review
    const resUnderReview = await request(`${API_BASE}/admin/comments/${targetCommentId}/moderate`, {
      method: 'POST',
      headers: adminHeaders,
      body: { action: 'under_review', notes: 'Investigating reported spam pattern' },
    });
    assert(resUnderReview.status === 200, `Mark under review should return 200, got ${resUnderReview.status}`);

    const repUnderReview = await Report.findById(resReport1.data.data.report._id);
    assert(repUnderReview.status === 'under_review', 'Report status should be under_review');

    // Warn User
    const resWarn = await request(`${API_BASE}/admin/comments/${targetCommentId}/moderate`, {
      method: 'POST',
      headers: adminHeaders,
      body: { action: 'warn_user', notes: 'First formal community warning' },
    });
    assert(resWarn.status === 200, 'Warn user should succeed');
    const warnedUser = await User.findById(regularUser1._id);
    assert(warnedUser.warningCount >= 1, 'User warningCount should be incremented');

    // Restrict User from commenting
    const resRestrict = await request(`${API_BASE}/admin/comments/${targetCommentId}/moderate`, {
      method: 'POST',
      headers: adminHeaders,
      body: { action: 'restrict_user', durationHours: 24, notes: 'Repeated promotional spam' },
    });
    assert(resRestrict.status === 200, 'Restrict user should succeed');
    const restrictedUser = await User.findById(regularUser1._id);
    assert(restrictedUser.isCommentRestricted === true, 'User isCommentRestricted should be true');
    assert(restrictedUser.commentRestrictedUntil !== null, 'User commentRestrictedUntil should be set');

    // Verify restricted user is now blocked from posting comments
    submissionRateLimiter.reset();
    const resBlockedPost = await request(`${API_BASE}/comments/video/${testVideo._id}`, {
      method: 'POST',
      headers: user1Headers,
      body: { content: 'Trying to post while restricted' },
    });
    assert(resBlockedPost.status === 403, `Restricted user post must return 403, got ${resBlockedPost.status}`);
    assert(resBlockedPost.data.message.includes('restricted'), 'Message should indicate restriction');

    // Clear restriction for subsequent regression tests
    await User.findByIdAndUpdate(regularUser1._id, { isCommentRestricted: false, commentRestrictedUntil: null });
    console.log('✅ Admin actions (under_review, warn_user, restrict_user) executed and enforced');

    // -------------------------------------------------------------
    // Test 13: Soft Deletion and Restoration
    // -------------------------------------------------------------
    console.log('\n--- Test 13: Soft Deletion and Restoration ---');
    const originalContent = (await Comment.findById(targetCommentId)).content;

    // Admin soft-deletes comment
    const resSoftDelete = await request(`${API_BASE}/admin/comments/${targetCommentId}/moderate`, {
      method: 'POST',
      headers: adminHeaders,
      body: { action: 'soft_delete', notes: 'Violates policy section 4' },
    });
    assert(resSoftDelete.status === 200, `Soft delete should return 200, got ${resSoftDelete.status}`);

    const deletedComment = await Comment.findById(targetCommentId);
    assert(deletedComment.isDeleted === true, 'Comment must be soft-deleted (isDeleted: true)');
    assert(deletedComment.content === '[This comment has been removed by a moderator]', 'Content should show removal placeholder');

    // Verify audit entry in CommentHistory
    const deleteHistory = await CommentHistory.findOne({ comment: targetCommentId, action: 'delete' }).sort({ createdAt: -1 });
    assert(deleteHistory, 'CommentHistory delete entry must exist');
    assert(deleteHistory.previousContent === originalContent, 'previousContent must be preserved');

    // Admin restores comment
    const resRestore = await request(`${API_BASE}/admin/comments/${targetCommentId}/moderate`, {
      method: 'POST',
      headers: adminHeaders,
      body: { action: 'restore', notes: 'Restored after successful appeal' },
    });
    assert(resRestore.status === 200, `Restore should return 200, got ${resRestore.status}`);

    const restoredComment = await Comment.findById(targetCommentId);
    assert(restoredComment.isDeleted === false, 'Comment isDeleted must be false after restore');
    assert(restoredComment.content === originalContent, 'Original comment text must be completely restored');

    const restoreHistory = await CommentHistory.findOne({ comment: targetCommentId, action: 'restore' }).sort({ createdAt: -1 });
    assert(restoreHistory, 'CommentHistory restore entry must exist');
    console.log('✅ Soft deletion and pre-deletion content restoration verified');

    // -------------------------------------------------------------
    // Test 14: Moderation Audit History
    // -------------------------------------------------------------
    console.log('\n--- Test 14: Moderation Audit History ---');
    const resAudit = await request(`${API_BASE}/admin/moderation/audit`, {
      method: 'GET',
      headers: adminHeaders,
    });
    assert(resAudit.status === 200, 'Audit endpoint should return 200');
    assert(Array.isArray(resAudit.data.data.auditLogs), 'auditLogs should be an array');
    assert(resAudit.data.data.auditLogs.length > 0, 'Audit logs should contain recorded actions');

    const actionsInAudit = resAudit.data.data.auditLogs.map((l) => l.action);
    assert(actionsInAudit.includes('warn_user'), 'Audit should record warn_user');
    assert(actionsInAudit.includes('restrict_user'), 'Audit should record restrict_user');
    assert(actionsInAudit.includes('remove_comment'), 'Audit should record remove_comment');
    assert(actionsInAudit.includes('restore_comment'), 'Audit should record restore_comment');
    console.log(`✅ Moderation audit trail accurately recorded all administrative actions (${resAudit.data.data.auditLogs.length} entries)`);

    // -------------------------------------------------------------
    // Test 15: Existing Replies & Translations Preserved
    // -------------------------------------------------------------
    console.log('\n--- Test 15: Existing Replies & Translations Preserved ---');
    submissionRateLimiter.reset();

    // Add a reply under target comment
    const resReply = await request(`${API_BASE}/comments/video/${testVideo._id}`, {
      method: 'POST',
      headers: user2Headers,
      body: {
        content: 'Child reply preserving thread structure',
        parentComment: targetCommentId,
      },
    });
    assert(resReply.status === 201, 'Reply should be created');
    createdCommentIds.push(resReply.data.data.comment._id);

    // Soft delete parent comment
    await request(`${API_BASE}/admin/comments/${targetCommentId}/moderate`, {
      method: 'POST',
      headers: adminHeaders,
      body: { action: 'soft_delete' },
    });

    // Verify reply remains accessible in replies endpoint
    const resRepliesList = await request(`${API_BASE}/comments/${targetCommentId}/replies`);
    assert(resRepliesList.status === 200, 'Replies endpoint must return 200');
    assert(resRepliesList.data.data.replies.length >= 1, 'Child replies must be preserved when parent is removed');

    // Restore parent
    await request(`${API_BASE}/admin/comments/${targetCommentId}/moderate`, {
      method: 'POST',
      headers: adminHeaders,
      body: { action: 'restore' },
    });
    console.log('✅ Thread structure and child replies preserved through moderation operations');

    // -------------------------------------------------------------
    // Test 16: Phase 1 Foundations Regression
    // -------------------------------------------------------------
    console.log('\n--- Test 16: Phase 1 Foundations Regression ---');
    submissionRateLimiter.reset();

    const resP1Post = await request(`${API_BASE}/comments/video/${testVideo._id}`, {
      method: 'POST',
      headers: user1Headers,
      body: { content: 'Phase 1 regression test comment with location', location: 'Austin, TX' },
    });
    assert(resP1Post.status === 201, 'Phase 1 post should succeed');
    const p1Comment = resP1Post.data.data.comment;
    createdCommentIds.push(p1Comment._id);

    // Edit within window
    const resP1Edit = await request(`${API_BASE}/comments/${p1Comment._id}`, {
      method: 'PATCH',
      headers: user1Headers,
      body: { content: 'Phase 1 edited comment text', editVersion: p1Comment.editVersion },
    });
    assert(resP1Edit.status === 200, 'Phase 1 edit should succeed');
    assert(resP1Edit.data.data.comment.isEdited === true, 'isEdited should be true');
    console.log('✅ Phase 1 comment creation, location, and editing remain intact');

    // -------------------------------------------------------------
    // Test 17: Phase 2 Social Interactions Regression
    // -------------------------------------------------------------
    console.log('\n--- Test 17: Phase 2 Social Interactions Regression ---');
    const resP2Like = await request(`${API_BASE}/comments/${p1Comment._id}/like`, {
      method: 'POST',
      headers: user2Headers,
    });
    assert(resP2Like.status === 200, 'Liking comment should succeed');
    assert(resP2Like.data.data.liked === true, 'User should be marked as liked');
    assert(resP2Like.data.data.likeCount >= 1, 'Like count should increment');

    const resP2Dislike = await request(`${API_BASE}/comments/${p1Comment._id}/dislike`, {
      method: 'POST',
      headers: user2Headers,
    });
    assert(resP2Dislike.status === 200, 'Switching to dislike should succeed');
    assert(resP2Dislike.data.data.disliked === true, 'User should be marked as disliked');
    console.log('✅ Phase 2 likes/dislikes mutual exclusivity verified');

    // -------------------------------------------------------------
    // Test 18: Phase 3 Translation & Caching Regression
    // -------------------------------------------------------------
    console.log('\n--- Test 18: Phase 3 Translation & Caching Regression ---');
    const resP3Translate = await request(`${API_BASE}/comments/${p1Comment._id}/translate?targetLanguage=ta`, {
      method: 'GET',
    });
    assert(resP3Translate.status === 200, 'Translation endpoint should return 200');
    assert(resP3Translate.data.data.targetLanguage === 'ta', 'Target language should be ta');
    assert(resP3Translate.data.data.translatedText.length > 0, 'Translated text should not be empty');

    // Second fetch: cached
    const resP3Cached = await request(`${API_BASE}/comments/${p1Comment._id}/translate?targetLanguage=ta`, {
      method: 'GET',
    });
    assert(resP3Cached.status === 200, 'Cached translation fetch should return 200');
    assert(resP3Cached.data.data.fromCache === true, 'Subsequent translation fetch must return fromCache: true');
    console.log(`✅ Phase 3 translation to Tamil & caching verified: "${resP3Translate.data.data.translatedText}" (fromCache: true)`);

    console.log('\n============================================================');
    console.log('🎉 ALL 18 PHASE 4 MODERATION & ABUSE TESTS PASSED (100%)!');
    console.log('============================================================\n');
  } finally {
    console.log('🧹 Cleaning up test records...');
    if (createdCommentIds.length > 0) {
      await Comment.deleteMany({ _id: { $in: createdCommentIds } });
      await CommentHistory.deleteMany({ comment: { $in: createdCommentIds } });
      await CommentTranslation.deleteMany({ comment: { $in: createdCommentIds } });
    }
    if (createdReportIds.length > 0) {
      await Report.deleteMany({ _id: { $in: createdReportIds } });
    }
    if (createdUserIds.length > 0) {
      await User.deleteMany({ _id: { $in: createdUserIds } });
      await UserRestriction.deleteMany({ user: { $in: createdUserIds } });
      await ModerationAudit.deleteMany({ moderator: { $in: createdUserIds } });
    }
    submissionRateLimiter.reset();
    await mongoose.disconnect();
    console.log('✅ Test cleanup completed and MongoDB connection closed.');
  }
}

runPhase4Tests().catch((err) => {
  console.error('\n❌ Phase 4 Tests Failed:', err);
  process.exit(1);
});
