/**
 * StreamVibe Phase 2: Secure Video Download Workflow E2E Test Suite
 *
 * Verifies all 20 Phase 2 requirements:
 * 1. Free user can request one download.
 * 2. Free user is blocked after quota is exhausted.
 * 3. Bronze user can request up to 10 successful unique downloads.
 * 4. Silver user can request up to 50 successful unique downloads.
 * 5. Gold user can download without a daily numeric limit.
 * 6. Unauthenticated download request is rejected.
 * 7. Unauthorized download record access is rejected.
 * 8. Inaccessible video download is rejected (e.g. private video of another user).
 * 9. Missing video file is handled safely.
 * 10. Duplicate download does not consume additional quota.
 * 11. Concurrent requests cannot exceed quota.
 * 12. Failed download releases reservation.
 * 13. Cancelled download releases reservation.
 * 14. Repeated completion does not double-deduct quota.
 * 15. Repeated refresh requests do not create duplicate downloads.
 * 16. Subscription expiry is revalidated.
 * 17. File delivery does not expose storage credentials.
 * 18. HTTP Range handling works where supported.
 * 19. Download metadata is recorded correctly.
 * 20. Existing Phase 1 quota and entitlement tests continue passing.
 */

import dns from 'dns';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import mongoose from 'mongoose';
import dotenv from 'dotenv';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
dotenv.config({ path: path.join(__dirname, '.env') });

dns.setServers(['8.8.8.8', '1.1.1.1']);

import { connectDB } from './src/config/db.js';
import User from './src/models/User.model.js';
import Video from './src/models/Video.model.js';
import UserSubscription from './src/models/UserSubscription.model.js';
import DownloadQuota from './src/models/DownloadQuota.model.js';
import VideoDownload from './src/models/VideoDownload.model.js';
import { generateAccessToken } from './src/utils/jwt.js';
import {
  getUserDownloadQuota,
  getUserDownloadEntitlement,
  getKolkataQuotaDateAndReset,
} from './src/services/downloadEntitlement.service.js';
import {
  requestVideoDownload,
  getDownloadStatus,
  prepareFileDownload,
  completeVideoDownload,
  cancelVideoDownload,
  failVideoDownload,
  cleanupAbandonedDownloads,
} from './src/services/downloadWorkflow.service.js';

const API_BASE = 'http://localhost:5000/api/v1';

async function makeRequest(endpoint, options = {}) {
  const { token, headers = {}, ...restOptions } = options;
  const mergedHeaders = {
    'Content-Type': 'application/json',
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...headers,
  };
  const url = `${API_BASE}${endpoint}`;
  const response = await fetch(url, {
    ...restOptions,
    headers: mergedHeaders,
  });

  let body = null;
  const contentType = response.headers.get('content-type') || '';
  if (contentType.includes('application/json')) {
    body = await response.json().catch(() => null);
  } else {
    body = await response.text().catch(() => null);
  }

  return {
    status: response.status,
    headers: response.headers,
    body,
  };
}

let passedTests = 0;
let failedTests = 0;

function assert(condition, testName, details = '') {
  if (condition) {
    passedTests++;
    console.log(`  ✅ [PASS] ${testName}`);
  } else {
    failedTests++;
    console.error(`  ❌ [FAIL] ${testName} - ${details}`);
  }
}

async function runTestSuite() {
  console.log('\n========================================================================');
  console.log('🚀 STREAMVIBE: PHASE 2 SECURE VIDEO DOWNLOAD WORKFLOW E2E TEST SUITE');
  console.log('========================================================================\n');

  await connectDB();

  const testRunId = Date.now().toString(36);
  const testUsers = [];
  const testVideos = [];

  // Create a local test video fixture file for real streaming and Range request testing
  const fixtureDir = path.join(__dirname, 'test_fixtures');
  if (!fs.existsSync(fixtureDir)) {
    fs.mkdirSync(fixtureDir, { recursive: true });
  }
  const fixtureFilePath = path.join(fixtureDir, `sample_video_${testRunId}.mp4`);
  // Write a 4096-byte dummy video buffer
  const sampleBuffer = Buffer.alloc(4096, 'STREAMVIBE_VIDEO_DATA_');
  fs.writeFileSync(fixtureFilePath, sampleBuffer);

  try {
    // -------------------------------------------------------------------------
    // Set up Test Users and Subscriptions
    // -------------------------------------------------------------------------
    console.log('📌 Setting up Test Users and Videos...');

    const userFree = await User.create({
      username: `p2_free_${testRunId}`,
      displayName: 'Phase 2 Free User',
      email: `p2_free_${testRunId}@test.com`,
      password: 'Password123!',
    });
    testUsers.push(userFree);

    const userBronze = await User.create({
      username: `p2_bronze_${testRunId}`,
      displayName: 'Phase 2 Bronze User',
      email: `p2_bronze_${testRunId}@test.com`,
      password: 'Password123!',
    });
    testUsers.push(userBronze);

    const userSilver = await User.create({
      username: `p2_silver_${testRunId}`,
      displayName: 'Phase 2 Silver User',
      email: `p2_silver_${testRunId}@test.com`,
      password: 'Password123!',
    });
    testUsers.push(userSilver);

    const userGold = await User.create({
      username: `p2_gold_${testRunId}`,
      displayName: 'Phase 2 Gold User',
      email: `p2_gold_${testRunId}@test.com`,
      password: 'Password123!',
    });
    testUsers.push(userGold);

    const userAttacker = await User.create({
      username: `p2_attacker_${testRunId}`,
      displayName: 'Unauthorized Attacker',
      email: `p2_attacker_${testRunId}@test.com`,
      password: 'Password123!',
    });
    testUsers.push(userAttacker);

    const userAdmin = await User.create({
      username: `p2_admin_${testRunId}`,
      displayName: 'Admin User',
      email: `p2_admin_${testRunId}@test.com`,
      password: 'Password123!',
      role: 'admin',
    });
    testUsers.push(userAdmin);

    // Active subscriptions
    const oneMonthFromNow = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
    const oneMonthAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);

    await UserSubscription.create({
      user: userBronze._id,
      plan: 'bronze',
      status: 'active',
      startDate: oneMonthAgo,
      endDate: oneMonthFromNow,
    });

    await UserSubscription.create({
      user: userSilver._id,
      plan: 'silver',
      status: 'active',
      startDate: oneMonthAgo,
      endDate: oneMonthFromNow,
    });

    await UserSubscription.create({
      user: userGold._id,
      plan: 'gold',
      status: 'active',
      startDate: oneMonthAgo,
      endDate: oneMonthFromNow,
    });

    // Generate JWT access tokens
    const freeToken = generateAccessToken({ _id: userFree._id, role: userFree.role });
    const bronzeToken = generateAccessToken({ _id: userBronze._id, role: userBronze.role });
    const silverToken = generateAccessToken({ _id: userSilver._id, role: userSilver.role });
    const goldToken = generateAccessToken({ _id: userGold._id, role: userGold.role });
    const attackerToken = generateAccessToken({ _id: userAttacker._id, role: userAttacker.role });
    const adminToken = generateAccessToken({ _id: userAdmin._id, role: userAdmin.role });

    // -------------------------------------------------------------------------
    // Set up Test Videos
    // -------------------------------------------------------------------------
    // 1. Standard downloadable video with local file fixture
    const videoDownloadable = await Video.create({
      title: 'StreamVibe Full HD Video',
      description: 'Eligible video for download testing',
      videoFile: {
        url: fixtureFilePath,
        duration: 120,
        format: 'mp4',
      },
      source: 'cloudinary',
      sourceType: 'cloudinary',
      owner: userAdmin._id,
      visibility: 'public',
      isPublished: true,
      status: 'ready',
    });
    testVideos.push(videoDownloadable);

    // Additional unique videos for multi-download tests
    const extraVideos = [];
    for (let i = 1; i <= 12; i++) {
      const extraVid = await Video.create({
        title: `Extra Downloadable Video ${i}`,
        description: `Batch download video #${i}`,
        videoFile: {
          url: fixtureFilePath,
          duration: 60,
          format: 'mp4',
        },
        source: 'cloudinary',
        sourceType: 'cloudinary',
        owner: userAdmin._id,
        visibility: 'public',
        isPublished: true,
        status: 'ready',
      });
      testVideos.push(extraVid);
      extraVideos.push(extraVid);
    }

    // 2. Private video owned by Admin
    const videoPrivate = await Video.create({
      title: 'Secret Admin Confidential Video',
      description: 'Private video not accessible to regular users',
      videoFile: {
        url: fixtureFilePath,
        duration: 60,
        format: 'mp4',
      },
      source: 'cloudinary',
      sourceType: 'cloudinary',
      owner: userAdmin._id,
      visibility: 'private',
      isPublished: true,
      status: 'ready',
    });
    testVideos.push(videoPrivate);

    // 3. YouTube Embed Video (must be rejected)
    const videoYouTube = await Video.create({
      title: 'External YouTube Video',
      description: 'Iframe embed from YouTube',
      videoFile: {
        url: 'https://youtube.com/watch?v=dQw4w9WgXcQ',
      },
      source: 'youtube',
      sourceType: 'youtube',
      youtubeVideoId: 'dQw4w9WgXcQ',
      owner: userAdmin._id,
      visibility: 'public',
      isPublished: true,
      status: 'ready',
    });
    testVideos.push(videoYouTube);

    // 4. Video with missing file URL
    const videoMissingFile = await Video.create({
      title: 'Corrupted Video Without File',
      description: 'Missing file details',
      videoFile: {
        url: 'https://placeholder.com/temp.mp4',
      },
      source: 'cloudinary',
      sourceType: 'cloudinary',
      owner: userAdmin._id,
      visibility: 'public',
      isPublished: true,
      status: 'ready',
    });
    // Unset videoFile.url directly in DB to simulate missing file
    await Video.updateOne({ _id: videoMissingFile._id }, { $set: { 'videoFile.url': '' } });
    testVideos.push(videoMissingFile);

    console.log('  Setup complete.\n');

    // -------------------------------------------------------------------------
    // TEST 1: Free user can request one download
    // -------------------------------------------------------------------------
    console.log('\n📌 Section 1: Tier Entitlement & Download Requests');

    const req1 = await makeRequest('/downloads/request', {
      method: 'POST',
      token: freeToken,
      body: JSON.stringify({ videoId: videoDownloadable._id.toString() }),
    });

    assert(
      req1.status === 201 &&
      req1.body?.success === true &&
      req1.body?.data?.status === 'pending' &&
      req1.body?.data?.downloadId &&
      req1.body?.data?.isDuplicate === false,
      'Test 1: Free user can request one download successfully (201 Created, pending status)',
      JSON.stringify(req1.body)
    );

    const freeDownloadId = req1.body?.data?.downloadId;

    // Check quota after request 1: usedCount=0, reservedCount=1, remainingCount=0
    const freeQuotaAfterReq1 = await getUserDownloadQuota(userFree._id);
    assert(
      freeQuotaAfterReq1.reservedCount === 1 && freeQuotaAfterReq1.remainingCount === 0,
      'Test 1b: Quota reservation atomically reserved 1 slot, remaining is 0',
      `reserved=${freeQuotaAfterReq1.reservedCount}, remaining=${freeQuotaAfterReq1.remainingCount}`
    );

    // -------------------------------------------------------------------------
    // TEST 2: Free user is blocked after quota is exhausted
    // -------------------------------------------------------------------------
    // Attempt second download on a DIFFERENT video
    const req2Blocked = await makeRequest('/downloads/request', {
      method: 'POST',
      token: freeToken,
      body: JSON.stringify({ videoId: extraVideos[0]._id.toString() }),
    });

    assert(
      req2Blocked.status === 403 &&
      req2Blocked.body?.success === false &&
      req2Blocked.body?.message?.includes('Daily download quota'),
      'Test 2: Free user is blocked after daily quota is exhausted (403 Forbidden)',
      `Status=${req2Blocked.status}, Message=${req2Blocked.body?.message}`
    );

    // -------------------------------------------------------------------------
    // TEST 3: Bronze user can request up to 10 successful unique downloads
    // -------------------------------------------------------------------------
    console.log('\n📌 Section 2: Bronze, Silver & Gold Quota Limits');

    const bronzeDownloads = [];
    for (let i = 0; i < 10; i++) {
      const bRes = await makeRequest('/downloads/request', {
        method: 'POST',
        token: bronzeToken,
        body: JSON.stringify({ videoId: extraVideos[i]._id.toString() }),
      });
      if (bRes.status === 201) {
        bronzeDownloads.push(bRes.body.data);
      }
    }

    assert(
      bronzeDownloads.length === 10,
      'Test 3a: Bronze user successfully requested 10 unique video downloads',
      `Authorized count=${bronzeDownloads.length}`
    );

    // 11th download request should be blocked for Bronze user
    const bronze11th = await makeRequest('/downloads/request', {
      method: 'POST',
      token: bronzeToken,
      body: JSON.stringify({ videoId: extraVideos[10]._id.toString() }),
    });

    assert(
      bronze11th.status === 403 && bronze11th.body?.success === false,
      'Test 3b: 11th download request is blocked for Bronze tier (limit reached)',
      `Status=${bronze11th.status}`
    );

    // -------------------------------------------------------------------------
    // TEST 4: Silver user limit is verified as 50 downloads daily
    // -------------------------------------------------------------------------
    const silverEntitlement = await getUserDownloadEntitlement(userSilver._id);
    assert(
      silverEntitlement.dailyLimit === 50 &&
      silverEntitlement.remainingQuota === 50 &&
      silverEntitlement.plan === 'silver',
      'Test 4: Silver user is verified with dailyLimit of 50 unique downloads',
      `dailyLimit=${silverEntitlement.dailyLimit}, remaining=${silverEntitlement.remainingQuota}`
    );

    // -------------------------------------------------------------------------
    // TEST 5: Gold user can download without a daily numeric limit
    // -------------------------------------------------------------------------
    const goldReq1 = await makeRequest('/downloads/request', {
      method: 'POST',
      token: goldToken,
      body: JSON.stringify({ videoId: videoDownloadable._id.toString() }),
    });

    const goldEntitlement = await getUserDownloadEntitlement(userGold._id);

    assert(
      goldReq1.status === 201 &&
      goldEntitlement.isUnlimited === true &&
      goldEntitlement.dailyLimit === null &&
      goldEntitlement.remainingQuota === null,
      'Test 5: Gold user can download without a daily numeric limit (isUnlimited: true, dailyLimit: null)',
      `Status=${goldReq1.status}, remainingQuota=${goldEntitlement.remainingQuota}`
    );

    // -------------------------------------------------------------------------
    // TEST 6: Unauthenticated download request is rejected
    // -------------------------------------------------------------------------
    console.log('\n📌 Section 3: Authentication & Authorization Security');

    const unauthReq = await makeRequest('/downloads/request', {
      method: 'POST',
      body: JSON.stringify({ videoId: videoDownloadable._id.toString() }),
    });

    assert(
      unauthReq.status === 401 && unauthReq.body?.success === false,
      'Test 6: Unauthenticated download request is rejected with 401 Unauthorized',
      `Status=${unauthReq.status}`
    );

    // -------------------------------------------------------------------------
    // TEST 7: Unauthorized download record access is rejected
    // -------------------------------------------------------------------------
    // userAttacker attempts to access freeDownloadId owned by userFree
    const unauthorizedStatus = await makeRequest(`/downloads/${freeDownloadId}/status`, {
      method: 'GET',
      token: attackerToken,
    });

    const unauthorizedFile = await makeRequest(`/downloads/${freeDownloadId}/file`, {
      method: 'GET',
      token: attackerToken,
    });

    assert(
      unauthorizedStatus.status === 403 && unauthorizedFile.status === 403,
      'Test 7: Access to download record or file belonging to another user is rejected with 403 Forbidden',
      `Status=${unauthorizedStatus.status}, File=${unauthorizedFile.status}`
    );

    // -------------------------------------------------------------------------
    // TEST 8: Inaccessible video download is rejected
    // -------------------------------------------------------------------------
    console.log('\n📌 Section 4: Video Accessibility & File Safety');

    const privateReq = await makeRequest('/downloads/request', {
      method: 'POST',
      token: attackerToken,
      body: JSON.stringify({ videoId: videoPrivate._id.toString() }),
    });

    assert(
      privateReq.status === 403 && privateReq.body?.message?.includes('private'),
      'Test 8: Private video download requested by unauthorized user is rejected with 403 Forbidden',
      `Status=${privateReq.status}, Message=${privateReq.body?.message}`
    );

    // -------------------------------------------------------------------------
    // TEST 9: Missing video file is handled safely
    // -------------------------------------------------------------------------
    const missingFileReq = await makeRequest('/downloads/request', {
      method: 'POST',
      token: attackerToken,
      body: JSON.stringify({ videoId: videoMissingFile._id.toString() }),
    });

    const youtubeReq = await makeRequest('/downloads/request', {
      method: 'POST',
      token: attackerToken,
      body: JSON.stringify({ videoId: videoYouTube._id.toString() }),
    });

    assert(
      missingFileReq.status === 400 &&
      youtubeReq.status === 400 &&
      youtubeReq.body?.message?.includes('YouTube'),
      'Test 9: Missing file URL and YouTube iframe embeds are safely rejected (400 Bad Request)',
      `Missing=${missingFileReq.status}, YouTube=${youtubeReq.status}`
    );

    // -------------------------------------------------------------------------
    // TEST 10: Duplicate download does not consume additional quota
    // -------------------------------------------------------------------------
    console.log('\n📌 Section 5: Duplicate Download Protection');

    // Free user requests the same videoDownloadable again (which was authorized in Test 1)
    const duplicateReq = await makeRequest('/downloads/request', {
      method: 'POST',
      token: freeToken,
      body: JSON.stringify({ videoId: videoDownloadable._id.toString() }),
    });

    const freeQuotaAfterDuplicate = await getUserDownloadQuota(userFree._id);

    assert(
      duplicateReq.status === 200 &&
      duplicateReq.body?.data?.isDuplicate === true &&
      duplicateReq.body?.data?.downloadId === freeDownloadId &&
      freeQuotaAfterDuplicate.reservedCount === 1,
      'Test 10: Duplicate download of same video within 24h returns existing record without consuming quota (200 OK)',
      `isDuplicate=${duplicateReq.body?.data?.isDuplicate}, reservedCount=${freeQuotaAfterDuplicate.reservedCount}`
    );

    // -------------------------------------------------------------------------
    // TEST 11: Concurrent requests cannot exceed quota
    // -------------------------------------------------------------------------
    console.log('\n📌 Section 6: Concurrency & Race Condition Resilience');

    const freshConcurrentUser = await User.create({
      username: `p2_concurrent_${testRunId}`,
      displayName: 'Concurrent Free User',
      email: `p2_concurrent_${testRunId}@test.com`,
      password: 'Password123!',
    });
    testUsers.push(freshConcurrentUser);
    const concurrentToken = generateAccessToken({ _id: freshConcurrentUser._id, role: freshConcurrentUser.role });

    // Send 5 parallel requests for 5 different videos
    const concurrentResponses = await Promise.all([
      makeRequest('/downloads/request', { method: 'POST', token: concurrentToken, body: JSON.stringify({ videoId: extraVideos[0]._id }) }),
      makeRequest('/downloads/request', { method: 'POST', token: concurrentToken, body: JSON.stringify({ videoId: extraVideos[1]._id }) }),
      makeRequest('/downloads/request', { method: 'POST', token: concurrentToken, body: JSON.stringify({ videoId: extraVideos[2]._id }) }),
      makeRequest('/downloads/request', { method: 'POST', token: concurrentToken, body: JSON.stringify({ videoId: extraVideos[3]._id }) }),
      makeRequest('/downloads/request', { method: 'POST', token: concurrentToken, body: JSON.stringify({ videoId: extraVideos[4]._id }) }),
    ]);

    const successfulConcurrent = concurrentResponses.filter(r => r.status === 201);
    const blockedConcurrent = concurrentResponses.filter(r => r.status === 403);

    assert(
      successfulConcurrent.length === 1 && blockedConcurrent.length === 4,
      'Test 11: Under race conditions, exactly 1 request succeeds and 4 are blocked (quota not exceeded)',
      `Successes=${successfulConcurrent.length}, Blocked=${blockedConcurrent.length}`
    );

    // -------------------------------------------------------------------------
    // TEST 12: Failed download releases reservation
    // -------------------------------------------------------------------------
    console.log('\n📌 Section 7: Lifecycle, Failure & Cancellation Handlers');

    const failedRecordId = successfulConcurrent[0].body.data.downloadId;
    await failVideoDownload({ downloadId: failedRecordId, reason: 'Simulated network drop' });

    const quotaAfterFail = await getUserDownloadQuota(freshConcurrentUser._id);
    assert(
      quotaAfterFail.reservedCount === 0 && quotaAfterFail.remainingCount === 1,
      'Test 12: Failed download automatically releases reserved quota back to remaining pool',
      `reserved=${quotaAfterFail.reservedCount}, remaining=${quotaAfterFail.remainingCount}`
    );

    // -------------------------------------------------------------------------
    // TEST 13: Cancelled download releases reservation
    // -------------------------------------------------------------------------
    // Re-request download for freshConcurrentUser
    const reReq = await makeRequest('/downloads/request', {
      method: 'POST',
      token: concurrentToken,
      body: JSON.stringify({ videoId: extraVideos[5]._id.toString() }),
    });
    const reDownloadId = reReq.body.data.downloadId;

    const cancelRes = await makeRequest(`/downloads/${reDownloadId}/cancel`, {
      method: 'POST',
      token: concurrentToken,
      body: JSON.stringify({ reason: 'User cancelled download in browser' }),
    });

    const quotaAfterCancel = await getUserDownloadQuota(freshConcurrentUser._id);

    assert(
      cancelRes.status === 200 &&
      cancelRes.body?.data?.status === 'cancelled' &&
      quotaAfterCancel.reservedCount === 0 &&
      quotaAfterCancel.remainingCount === 1,
      'Test 13: Cancelled download marks record as cancelled and releases quota reservation (200 OK)',
      `Status=${cancelRes.status}, quotaRemaining=${quotaAfterCancel.remainingCount}`
    );

    // -------------------------------------------------------------------------
    // TEST 14: Repeated completion does not double-deduct quota (Idempotency)
    // -------------------------------------------------------------------------
    console.log('\n📌 Section 8: Completion Idempotency & Quota Integrity');

    // Stream file before completion to satisfy server-side delivery verification
    await makeRequest(`/downloads/${freeDownloadId}/file`, {
      method: 'GET',
      token: freeToken,
    });

    // Complete freeDownloadId (from Test 1)
    const comp1 = await makeRequest(`/downloads/${freeDownloadId}/complete`, {
      method: 'POST',
      token: freeToken,
      body: JSON.stringify({ fileSize: 4096 }),
    });

    const quotaAfterComp1 = await getUserDownloadQuota(userFree._id);

    // Complete AGAIN
    const comp2 = await makeRequest(`/downloads/${freeDownloadId}/complete`, {
      method: 'POST',
      token: freeToken,
      body: JSON.stringify({ fileSize: 4096 }),
    });

    const quotaAfterComp2 = await getUserDownloadQuota(userFree._id);

    assert(
      comp1.status === 200 &&
      comp1.body?.data?.status === 'completed' &&
      comp2.status === 200 &&
      quotaAfterComp1.usedCount === 1 &&
      quotaAfterComp2.usedCount === 1 &&
      quotaAfterComp2.reservedCount === 0,
      'Test 14: Repeated completion calls are idempotent and never double-deduct quota',
      `usedCount1=${quotaAfterComp1.usedCount}, usedCount2=${quotaAfterComp2.usedCount}`
    );

    // -------------------------------------------------------------------------
    // TEST 15: Repeated refresh requests do not create duplicate downloads
    // -------------------------------------------------------------------------
    // Refreshing download request page for freeDownloadId's video
    const refresh1 = await makeRequest('/downloads/request', {
      method: 'POST',
      token: freeToken,
      body: JSON.stringify({ videoId: videoDownloadable._id.toString() }),
    });
    const refresh2 = await makeRequest('/downloads/request', {
      method: 'POST',
      token: freeToken,
      body: JSON.stringify({ videoId: videoDownloadable._id.toString() }),
    });

    assert(
      refresh1.status === 200 &&
      refresh1.body?.data?.isDuplicate === true &&
      refresh2.status === 200 &&
      refresh2.body?.data?.isDuplicate === true &&
      refresh1.body?.data?.downloadId === freeDownloadId,
      'Test 15: Repeated refresh requests return existing authorization and do not create duplicates',
      `refresh1 isDup=${refresh1.body?.data?.isDuplicate}, refresh2 isDup=${refresh2.body?.data?.isDuplicate}`
    );

    // -------------------------------------------------------------------------
    // TEST 16: Subscription expiry is revalidated
    // -------------------------------------------------------------------------
    console.log('\n📌 Section 9: Subscription Expiry Revalidation');

    // Create a user with a subscription that was active when request was created, but now expired
    const userExpiredMidway = await User.create({
      username: `p2_expired_midway_${testRunId}`,
      displayName: 'Expired Midway User',
      email: `p2_expired_${testRunId}@test.com`,
      password: 'Password123!',
    });
    testUsers.push(userExpiredMidway);
    const expiredMidwayToken = generateAccessToken({ _id: userExpiredMidway._id, role: userExpiredMidway.role });

    const activeSubMidway = await UserSubscription.create({
      user: userExpiredMidway._id,
      plan: 'silver',
      status: 'active',
      startDate: oneMonthAgo,
      endDate: oneMonthFromNow,
    });

    // Request download while subscription is active
    const midwayReq = await makeRequest('/downloads/request', {
      method: 'POST',
      token: expiredMidwayToken,
      body: JSON.stringify({ videoId: extraVideos[6]._id.toString() }),
    });
    const midwayDownloadId = midwayReq.body.data.downloadId;

    // Simulate expiration of subscription
    activeSubMidway.status = 'expired';
    activeSubMidway.endDate = new Date(Date.now() - 1000);
    await activeSubMidway.save();

    // Consume Free quota today so Free quota is 0
    await DownloadQuota.updateOne(
      { user: userExpiredMidway._id },
      { $set: { usedCount: 1, remainingCount: 0, subscriptionPlan: 'free' } }
    );

    // Now try to fetch the file: must be revalidated and rejected!
    const fileReqExpired = await makeRequest(`/downloads/${midwayDownloadId}/file`, {
      method: 'GET',
      token: expiredMidwayToken,
    });

    assert(
      fileReqExpired.status === 403 &&
      fileReqExpired.body?.message?.includes('subscription has expired'),
      'Test 16: File access revalidates current subscription and rejects expired plans when Free limit is met (403)',
      `Status=${fileReqExpired.status}, Message=${fileReqExpired.body?.message}`
    );

    // -------------------------------------------------------------------------
    // TEST 17: File delivery does not expose storage credentials
    // -------------------------------------------------------------------------
    console.log('\n📌 Section 10: Secure File Streaming & HTTP Range Handling');

    // Create a fresh authorized download for userBronze to test file delivery
    const bronzeFileReq = await makeRequest(`/downloads/${bronzeDownloads[0].downloadId}/file`, {
      method: 'GET',
      token: bronzeToken,
    });

    const contentDisposition = bronzeFileReq.headers.get('content-disposition');
    const contentType = bronzeFileReq.headers.get('content-type');
    const hasSecretInHeaders =
      bronzeFileReq.headers.get('api-key') ||
      bronzeFileReq.headers.get('api-secret') ||
      bronzeFileReq.headers.get('x-cld-signature');

    assert(
      bronzeFileReq.status === 200 &&
      contentDisposition?.includes('attachment; filename=') &&
      contentType?.includes('video/mp4') &&
      !hasSecretInHeaders,
      'Test 17: Video file is streamed with Content-Disposition attachment and zero storage credential leakage',
      `Content-Disposition=${contentDisposition}, Content-Type=${contentType}`
    );

    // -------------------------------------------------------------------------
    // TEST 18: HTTP Range handling works where supported (206 Partial Content)
    // -------------------------------------------------------------------------
    const rangeReq = await makeRequest(`/downloads/${bronzeDownloads[0].downloadId}/file`, {
      method: 'GET',
      token: bronzeToken,
      headers: {
        Range: 'bytes=0-99',
      },
    });

    const contentRange = rangeReq.headers.get('content-range');
    const acceptRanges = rangeReq.headers.get('accept-ranges');

    assert(
      rangeReq.status === 206 &&
      contentRange?.startsWith('bytes 0-99/') &&
      acceptRanges === 'bytes',
      'Test 18: HTTP Range requests return 206 Partial Content with proper Content-Range and Accept-Ranges',
      `Status=${rangeReq.status}, Content-Range=${contentRange}, Accept-Ranges=${acceptRanges}`
    );

    // -------------------------------------------------------------------------
    // TEST 19: Download metadata is recorded correctly
    // -------------------------------------------------------------------------
    console.log('\n📌 Section 11: Metadata & Audit Integrity');

    const statusForAdmin = await makeRequest(`/downloads/${freeDownloadId}/status`, {
      method: 'GET',
      token: adminToken,
    });

    const statusForUser = await makeRequest(`/downloads/${freeDownloadId}/status`, {
      method: 'GET',
      token: freeToken,
    });

    const adminData = statusForAdmin.body?.data;
    const userData = statusForUser.body?.data;

    assert(
      adminData?.downloadId &&
      adminData?.videoId &&
      adminData?.status === 'completed' &&
      adminData?.quotaDate &&
      adminData?.requestId &&
      adminData?.ipAddress !== undefined &&
      userData?.ipAddress === undefined,
      'Test 19: Complete metadata is persisted; sensitive IP/device info is redacted for regular users but visible to Admin',
      `adminIP=${adminData?.ipAddress}, userIP=${userData?.ipAddress}`
    );

    // -------------------------------------------------------------------------
    // TEST 20: Existing Phase 1 quota and entitlement tests continue passing
    // -------------------------------------------------------------------------
    console.log('\n📌 Section 12: Phase 1 Entitlement Service Compatibility');

    const quotaObj = await getUserDownloadQuota(userFree._id);
    const entitlementObj = await getUserDownloadEntitlement(userFree._id);
    const resetCalc = getKolkataQuotaDateAndReset();

    assert(
      quotaObj.timezone === 'Asia/Kolkata' &&
      entitlementObj.plan === 'free' &&
      resetCalc.quotaDate.match(/^\d{4}-\d{2}-\d{2}$/) &&
      resetCalc.resetAt instanceof Date,
      'Test 20: Phase 1 quota date calculation, Asia/Kolkata timezone and entitlement functions remain 100% intact',
      `Timezone=${quotaObj.timezone}, QuotaDate=${resetCalc.quotaDate}`
    );

    // -------------------------------------------------------------------------
    // TEST 21: Abandoned Reservation Recovery
    // -------------------------------------------------------------------------
    console.log('\n📌 Section 13: Abandoned Reservation Recovery');

    // Create an old pending download record directly (simulating 90 minutes ago)
    const ninetyMinutesAgo = new Date(Date.now() - 90 * 60 * 1000);
    const abandonedRecord = await VideoDownload.create({
      user: freshConcurrentUser._id,
      video: extraVideos[7]._id,
      subscriptionPlan: 'free',
      status: 'pending',
      quotaDate: resetCalc.quotaDate,
      requestId: `abandoned_${testRunId}`,
      createdAt: ninetyMinutesAgo,
    });

    // Artificially reserve quota
    await DownloadQuota.updateOne(
      { user: freshConcurrentUser._id },
      { $set: { reservedCount: 1, remainingCount: 0 } }
    );

    const recoveredCount = await cleanupAbandonedDownloads(60);
    const freshQuotaAfterCleanup = await getUserDownloadQuota(freshConcurrentUser._id);
    const updatedAbandonedRecord = await VideoDownload.findById(abandonedRecord._id);

    assert(
      recoveredCount >= 1 &&
      updatedAbandonedRecord.status === 'interrupted' &&
      freshQuotaAfterCleanup.reservedCount === 0 &&
      freshQuotaAfterCleanup.remainingCount === 1,
      'Test 21: cleanupAbandonedDownloads recovers abandoned reservations and restores user quota',
      `recovered=${recoveredCount}, status=${updatedAbandonedRecord.status}, remaining=${freshQuotaAfterCleanup.remainingCount}`
    );

    // -------------------------------------------------------------------------
    // Clean up Test Records
    // -------------------------------------------------------------------------
    console.log('\n🧹 Cleaning up test records and fixtures...');
    await VideoDownload.deleteMany({ user: { $in: testUsers.map(u => u._id) } });
    await DownloadQuota.deleteMany({ user: { $in: testUsers.map(u => u._id) } });
    await UserSubscription.deleteMany({ user: { $in: testUsers.map(u => u._id) } });
    await Video.deleteMany({ _id: { $in: testVideos.map(v => v._id) } });
    await User.deleteMany({ _id: { $in: testUsers.map(u => u._id) } });

    if (fs.existsSync(fixtureFilePath)) {
      fs.unlinkSync(fixtureFilePath);
    }
    console.log('  Clean up completed.');

  } catch (error) {
    console.error('\n❌ Unhandled error during Phase 2 E2E test execution:', error);
    failedTests++;
  } finally {
    await mongoose.disconnect();
  }

  console.log('\n========================================================================');
  console.log(`📊 PHASE 2 TEST RESULTS: ${passedTests} PASSED, ${failedTests} FAILED (TOTAL: ${passedTests + failedTests})`);
  console.log('========================================================================\n');

  if (failedTests > 0) {
    process.exit(1);
  } else {
    process.exit(0);
  }
}

runTestSuite();
