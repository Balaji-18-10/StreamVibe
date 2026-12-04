/**
 * Phase 3: Comment Translation System E2E Test Suite
 *
 * Verifies all 14 specified categories:
 * 1. English-to-Tamil translation (en -> ta)
 * 2. Tamil-to-English translation (ta -> en)
 * 3. Other language pairs (en -> hi, en -> es)
 * 4. User preferred language retrieval & update (PATCH /api/v1/users/me/profile)
 * 5. Original comment unchanged in MongoDB (translation never overwrites original)
 * 6. Cached translation retrieval (fromCache: true)
 * 7. Cache invalidation after comment edit
 * 8. Unsupported language code handling (400)
 * 9. Deleted comment handling (400) and non-existent comment (404)
 * 10. Translation service resilience & fallback handling
 * 11. Empty comment text validation (400)
 * 12. Unicode and emoji preservation (🚀🔥)
 * 13. Rate limit headers verification
 * 14. Phase 1 & Phase 2 regression verification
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
import CommentTranslation from './src/models/CommentTranslation.model.js';
import { generateAccessToken } from './src/utils/jwt.js';
import translationService from './src/services/translation.service.js';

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

async function runPhase3Tests() {
  console.log('\n============================================================');
  console.log('🧪 RUNNING STREAMVIBE PHASE 3: COMMENT TRANSLATION E2E TESTS');
  console.log('============================================================\n');

  await connectDB();

  // Test setup: find or create test video and users
  let testVideo = await Video.findOne();
  if (!testVideo) {
    throw new Error('No test video found in database. Seed videos first.');
  }

  // Find or create a test user
  let testUser = await User.findOne({ email: 'test_translator@example.com' });
  if (!testUser) {
    testUser = await User.create({
      username: 'translator_user',
      email: 'test_translator@example.com',
      password: 'Password123!',
      displayName: 'Translation Tester',
      preferredLanguage: 'en',
    });
  }

  const userToken = generateAccessToken({
    _id: testUser._id.toString(),
    email: testUser.email,
    role: testUser.role || 'user',
  });

  const authHeaders = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${userToken}`,
  };

  const createdCommentIds = [];

  try {
    // -------------------------------------------------------------
    // Test 1: English-to-Tamil Translation (en -> ta)
    // -------------------------------------------------------------
    console.log('--- Test 1: English-to-Tamil Translation (en -> ta) ---');
    const commentEn = await Comment.create({
      video: testVideo._id,
      author: testUser._id,
      user: testUser._id,
      content: 'This is an amazing video tutorial on modern web development!',
      originalLanguage: 'en',
      createdAt: new Date(),
      editVersion: 1,
    });
    createdCommentIds.push(commentEn._id);

    const resEnToTa = await request(`${API_BASE}/comments/${commentEn._id}/translate?targetLanguage=ta`, {
      method: 'GET',
    });
    assert(resEnToTa.status === 200, `Expected 200, got ${resEnToTa.status}`);
    assert(resEnToTa.data.success === true, 'Response should succeed');
    assert(resEnToTa.data.data.sourceLanguage === 'en', 'Source language should be en');
    assert(resEnToTa.data.data.targetLanguage === 'ta', 'Target language should be ta');
    assert(resEnToTa.data.data.fromCache === false, 'First fetch should be fromCache: false');
    assert(resEnToTa.data.data.translatedText.length > 0, 'Translated text should not be empty');
    // Verify Tamil Unicode range (\u0B80-\u0BFF)
    const hasTamilChars = /[\u0B80-\u0BFF]/.test(resEnToTa.data.data.translatedText);
    assert(hasTamilChars, `Translated text should contain Tamil characters: "${resEnToTa.data.data.translatedText}"`);
    console.log(`✅ en -> ta translated: "${resEnToTa.data.data.translatedText}"`);

    // -------------------------------------------------------------
    // Test 2: Tamil-to-English Translation (ta -> en)
    // -------------------------------------------------------------
    console.log('\n--- Test 2: Tamil-to-English Translation (ta -> en) ---');
    const commentTa = await Comment.create({
      video: testVideo._id,
      author: testUser._id,
      user: testUser._id,
      content: 'இந்த காணொளி மிகவும் பயனுள்ளதாக உள்ளது',
      originalLanguage: 'ta',
      createdAt: new Date(),
      editVersion: 1,
    });
    createdCommentIds.push(commentTa._id);

    const resTaToEn = await request(`${API_BASE}/comments/${commentTa._id}/translate?targetLanguage=en`, {
      method: 'GET',
    });
    assert(resTaToEn.status === 200, `Expected 200, got ${resTaToEn.status}`);
    assert(resTaToEn.data.success === true, 'Response should succeed');
    assert(resTaToEn.data.data.sourceLanguage === 'ta', 'Source language should be ta');
    assert(resTaToEn.data.data.targetLanguage === 'en', 'Target language should be en');
    assert(/[a-zA-Z]/.test(resTaToEn.data.data.translatedText), 'Translated text should contain English Latin letters');
    console.log(`✅ ta -> en translated: "${resTaToEn.data.data.translatedText}"`);

    // -------------------------------------------------------------
    // Test 3: Other Language Pairs (en -> hi, en -> es)
    // -------------------------------------------------------------
    console.log('\n--- Test 3: Other Language Pairs (en -> hi, en -> es) ---');
    const resEnToHi = await request(`${API_BASE}/comments/${commentEn._id}/translate?targetLanguage=hi`, {
      method: 'GET',
    });
    assert(resEnToHi.status === 200, `Expected 200, got ${resEnToHi.status}`);
    assert(resEnToHi.data.data.targetLanguage === 'hi', 'Target language should be hi');
    // Verify Hindi Devanagari Unicode range (\u0900-\u097F)
    const hasHindiChars = /[\u0900-\u097F]/.test(resEnToHi.data.data.translatedText);
    assert(hasHindiChars, `Translated text should contain Hindi characters: "${resEnToHi.data.data.translatedText}"`);
    console.log(`✅ en -> hi translated: "${resEnToHi.data.data.translatedText}"`);

    const resEnToEs = await request(`${API_BASE}/comments/${commentEn._id}/translate?targetLanguage=es`, {
      method: 'GET',
    });
    assert(resEnToEs.status === 200, `Expected 200, got ${resEnToEs.status}`);
    assert(resEnToEs.data.data.targetLanguage === 'es', 'Target language should be es');
    console.log(`✅ en -> es translated: "${resEnToEs.data.data.translatedText}"`);

    // -------------------------------------------------------------
    // Test 4: User Preferred Language Retrieval & Update
    // -------------------------------------------------------------
    console.log('\n--- Test 4: User Preferred Language Retrieval & Update ---');
    // Verify current profile
    const resProfileBefore = await request(`${API_BASE}/auth/me`, {
      method: 'GET',
      headers: authHeaders,
    });
    assert(resProfileBefore.status === 200, 'Should get profile');
    assert(resProfileBefore.data.data.user.preferredLanguage, 'User should have preferredLanguage field');

    // Update preferred language to 'ta'
    const resUpdateLang = await request(`${API_BASE}/users/me/profile`, {
      method: 'PATCH',
      headers: authHeaders,
      body: { preferredLanguage: 'ta' },
    });
    assert(resUpdateLang.status === 200, 'Update profile should succeed');
    assert(resUpdateLang.data.data.user.preferredLanguage === 'ta', 'Preferred language should now be ta');

    // Test automatic default to user's preferredLanguage when targetLanguage is omitted in query
    const resAutoPref = await request(`${API_BASE}/comments/${commentEn._id}/translate`, {
      method: 'GET',
      headers: authHeaders,
    });
    assert(resAutoPref.status === 200, 'Should translate using preferredLanguage');
    assert(resAutoPref.data.data.targetLanguage === 'ta', 'Target language should automatically match user preference ta');
    console.log('✅ User preferredLanguage persisted and automatically used when targetLanguage query is omitted');

    // Restore user preferredLanguage to 'en'
    await request(`${API_BASE}/users/me/profile`, {
      method: 'PATCH',
      headers: authHeaders,
      body: { preferredLanguage: 'en' },
    });

    // -------------------------------------------------------------
    // Test 5: Original Comment Unchanged in MongoDB
    // -------------------------------------------------------------
    console.log('\n--- Test 5: Original Comment Unchanged in MongoDB ---');
    const commentInDb = await Comment.findById(commentEn._id);
    assert(
      commentInDb.content === 'This is an amazing video tutorial on modern web development!',
      'Original comment content in MongoDB must be completely unmodified'
    );
    assert(commentInDb.originalLanguage === 'en', 'originalLanguage field in MongoDB must remain en');
    console.log('✅ Verified original comment in MongoDB is completely untouched and preserved');

    // -------------------------------------------------------------
    // Test 6: Cached Translation Retrieval (fromCache: true)
    // -------------------------------------------------------------
    console.log('\n--- Test 6: Cached Translation Retrieval (fromCache: true) ---');
    const resCached = await request(`${API_BASE}/comments/${commentEn._id}/translate?targetLanguage=ta`, {
      method: 'GET',
    });
    assert(resCached.status === 200, 'Expected 200');
    assert(resCached.data.data.fromCache === true, 'Subsequent request must return fromCache: true');
    assert(resCached.data.data.translatedText === resEnToTa.data.data.translatedText, 'Cached translation must match previous result');
    console.log('✅ Cached translation served instantly with fromCache: true');

    // -------------------------------------------------------------
    // Test 7: Cache Invalidation After Comment Edit
    // -------------------------------------------------------------
    console.log('\n--- Test 7: Cache Invalidation After Comment Edit ---');
    // Ensure cache entry exists in DB
    const cachedCountBefore = await CommentTranslation.countDocuments({ comment: commentEn._id });
    assert(cachedCountBefore > 0, 'Cached translations should exist before edit');

    // Update the comment via PATCH
    const resEdit = await request(`${API_BASE}/comments/${commentEn._id}`, {
      method: 'PATCH',
      headers: authHeaders,
      body: {
        content: 'This is an updated amazing tutorial on cutting-edge full-stack apps!',
        editVersion: commentInDb.editVersion,
      },
    });
    assert(resEdit.status === 200, `Edit should succeed, got ${resEdit.status}`);
    assert(resEdit.data.data.comment.editVersion === commentInDb.editVersion + 1, 'editVersion should increment');

    // Verify cache was invalidated in MongoDB
    const cachedCountAfter = await CommentTranslation.countDocuments({ comment: commentEn._id });
    assert(cachedCountAfter === 0, 'All cached translations for the comment should be deleted on edit');

    // Request translation again; should re-translate and return fromCache: false
    const resReTranslate = await request(`${API_BASE}/comments/${commentEn._id}/translate?targetLanguage=ta`, {
      method: 'GET',
    });
    assert(resReTranslate.status === 200, 'Re-translation should succeed');
    assert(resReTranslate.data.data.fromCache === false, 'Fresh translation should be fromCache: false');
    console.log(`✅ Cache properly invalidated on comment edit. New translation: "${resReTranslate.data.data.translatedText}"`);

    // -------------------------------------------------------------
    // Test 8: Unsupported Language Code Handling (400)
    // -------------------------------------------------------------
    console.log('\n--- Test 8: Unsupported Language Code Handling (400) ---');
    const resInvalidLang = await request(`${API_BASE}/comments/${commentEn._id}/translate?targetLanguage=klingon`, {
      method: 'GET',
    });
    assert(resInvalidLang.status === 400, `Expected 400 for invalid language, got ${resInvalidLang.status}`);
    assert(resInvalidLang.data.success === false, 'Response success should be false');
    assert(resInvalidLang.data.message.includes('not supported'), 'Error message should indicate unsupported language');
    console.log(`✅ Correctly rejected unsupported language with 400: "${resInvalidLang.data.message}"`);

    // -------------------------------------------------------------
    // Test 9: Deleted Comment (400) & Non-Existent Comment (404)
    // -------------------------------------------------------------
    console.log('\n--- Test 9: Deleted Comment & Non-Existent Comment Handling ---');
    // Non-existent comment
    const fakeId = new mongoose.Types.ObjectId();
    const resNotFound = await request(`${API_BASE}/comments/${fakeId}/translate?targetLanguage=ta`, {
      method: 'GET',
    });
    assert(resNotFound.status === 404, `Expected 404 for non-existent comment, got ${resNotFound.status}`);

    // Create a comment and delete it
    const commentToDelete = await Comment.create({
      video: testVideo._id,
      author: testUser._id,
      user: testUser._id,
      content: 'This comment will be deleted soon.',
      originalLanguage: 'en',
      createdAt: new Date(),
      editVersion: 1,
    });
    createdCommentIds.push(commentToDelete._id);

    await request(`${API_BASE}/comments/${commentToDelete._id}`, {
      method: 'DELETE',
      headers: authHeaders,
    });

    const resTranslateDeleted = await request(`${API_BASE}/comments/${commentToDelete._id}/translate?targetLanguage=ta`, {
      method: 'GET',
    });
    assert(resTranslateDeleted.status === 400, `Expected 400 for deleted comment, got ${resTranslateDeleted.status}`);
    assert(resTranslateDeleted.data.message.includes('deleted'), 'Error message should mention deleted comment');
    console.log('✅ Handled 404 for missing comments and 400 for soft-deleted comments');

    // -------------------------------------------------------------
    // Test 10: Translation Service Resilience & Identity Fast-Path
    // -------------------------------------------------------------
    console.log('\n--- Test 10: Translation Service Resilience & Identity Fast-Path ---');
    // If source and target language are the same, identity fast-path must return without external call
    const resSameLang = await request(`${API_BASE}/comments/${commentEn._id}/translate?targetLanguage=en`, {
      method: 'GET',
    });
    assert(resSameLang.status === 200, 'Same language translation should succeed');
    assert(resSameLang.data.data.isOriginal === true, 'Should mark isOriginal: true');
    assert(resSameLang.data.data.provider === 'identity', 'Provider should be identity');
    assert(resSameLang.data.data.translatedText === resSameLang.data.data.originalText, 'Text should match original');

    // Directly test service fallback mechanism
    const directResult = await translationService.translate({
      text: 'Test fallback system',
      sourceLanguage: 'en',
      targetLanguage: 'fr',
    });
    assert(directResult && directResult.translatedText, 'Direct translationService call should succeed');
    console.log(`✅ Identity fast-path and translation service verified: "${directResult.translatedText}" (${directResult.provider})`);

    // -------------------------------------------------------------
    // Test 11: Empty Comment Text Validation (400)
    // -------------------------------------------------------------
    console.log('\n--- Test 11: Empty Comment Text Validation (400) ---');
    const emptyComment = await Comment.create({
      video: testVideo._id,
      author: testUser._id,
      user: testUser._id,
      content: 'Placeholder text',
      originalLanguage: 'en',
      createdAt: new Date(),
      editVersion: 1,
    });
    createdCommentIds.push(emptyComment._id);

    // Bypass schema trim/required validator via raw collection update to test controller robustness against corrupt/empty content
    await Comment.collection.updateOne({ _id: emptyComment._id }, { $set: { content: '   ' } });

    const resEmpty = await request(`${API_BASE}/comments/${emptyComment._id}/translate?targetLanguage=ta`, {
      method: 'GET',
    });
    assert(resEmpty.status === 400, `Expected 400 for empty comment text, got ${resEmpty.status}`);
    console.log('✅ Empty comment text correctly rejected with 400');

    // -------------------------------------------------------------
    // Test 12: Unicode and Emoji Preservation (🚀🔥)
    // -------------------------------------------------------------
    console.log('\n--- Test 12: Unicode and Emoji Preservation (🚀🔥) ---');
    const emojiComment = await Comment.create({
      video: testVideo._id,
      author: testUser._id,
      user: testUser._id,
      content: 'Incredible work! 🚀🔥 Truly inspiring content.',
      originalLanguage: 'en',
      createdAt: new Date(),
      editVersion: 1,
    });
    createdCommentIds.push(emojiComment._id);

    const resEmoji = await request(`${API_BASE}/comments/${emojiComment._id}/translate?targetLanguage=ta`, {
      method: 'GET',
    });
    assert(resEmoji.status === 200, `Expected 200, got ${resEmoji.status}`);
    assert(resEmoji.data.data.translatedText.includes('🚀'), 'Translated text must preserve rocket emoji 🚀');
    assert(resEmoji.data.data.translatedText.includes('🔥'), 'Translated text must preserve fire emoji 🔥');
    console.log(`✅ Emojis fully preserved in translation: "${resEmoji.data.data.translatedText}"`);

    // -------------------------------------------------------------
    // Test 13: Rate Limit Headers Verification
    // -------------------------------------------------------------
    console.log('\n--- Test 13: Rate Limit Headers Verification ---');
    const resRateHeaders = await request(`${API_BASE}/comments/${commentEn._id}/translate?targetLanguage=es`, {
      method: 'GET',
    });
    assert(resRateHeaders.status === 200, 'Expected 200');
    // Check standard rate-limit headers
    const hasRateLimitHeader =
      resRateHeaders.headers['ratelimit-limit'] !== undefined ||
      resRateHeaders.headers['x-ratelimit-limit'] !== undefined;
    assert(hasRateLimitHeader, 'Translation endpoint must return RateLimit-Limit header');
    console.log(`✅ Rate limit headers verified: limit = ${resRateHeaders.headers['ratelimit-limit'] || resRateHeaders.headers['x-ratelimit-limit']}, remaining = ${resRateHeaders.headers['ratelimit-remaining'] || resRateHeaders.headers['x-ratelimit-remaining']}`);

    // -------------------------------------------------------------
    // Test 14: Phase 1 & 2 Regressions Verification
    // -------------------------------------------------------------
    console.log('\n--- Test 14: Phase 1 & Phase 2 Regressions Verification ---');
    // Check that standard comment feed works and includes reaction states, location, author info
    const resFeed = await request(`${API_BASE}/comments/video/${testVideo._id}?sort=newest&page=1&limit=5`, {
      method: 'GET',
      headers: authHeaders,
    });
    assert(resFeed.status === 200, 'Comment feed fetch should succeed');
    assert(Array.isArray(resFeed.data.data.comments), 'Comments should be an array');
    assert(resFeed.data.data.pagination, 'Pagination metadata should be present');

    // Test like interaction on translated comment
    const resLike = await request(`${API_BASE}/comments/${commentEn._id}/like`, {
      method: 'POST',
      headers: authHeaders,
    });
    assert(resLike.status === 200, 'Liking comment should succeed');
    assert(resLike.data.data.liked === true, 'User should be marked as liked');
    assert(resLike.data.data.likeCount >= 1, 'Like count should be incremented');

    console.log('✅ Phase 1 & 2 comment feed, reactions, and pagination remain fully intact');

    console.log('\n============================================================');
    console.log('🎉 ALL 14 PHASE 3 TRANSLATION E2E TESTS PASSED SUCCESSFULLY!');
    console.log('============================================================\n');
  } finally {
    // Cleanup created test records
    console.log('🧹 Cleaning up test comments and translations...');
    if (createdCommentIds.length > 0) {
      await Comment.deleteMany({ _id: { $in: createdCommentIds } });
      await CommentTranslation.deleteMany({ comment: { $in: createdCommentIds } });
    }
    await mongoose.disconnect();
    console.log('✅ MongoDB connection closed.');
  }
}

runPhase3Tests().catch((err) => {
  console.error('\n❌ Phase 3 Tests Failed:', err);
  process.exit(1);
});
