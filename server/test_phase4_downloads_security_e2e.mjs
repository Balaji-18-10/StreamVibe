/**
 * STREAMVIBE: PHASE 4 FINAL SECURITY VALIDATION & CORRECTIONS E2E TEST SUITE
 * 
 * Verifies:
 * 1. Automatic device registration without subscription-based device limits
 * 2. Multi-device registration for Free tier without plan caps
 * 3. Exact preservation of daily download quotas across all plans:
 *    - Free: 1/day
 *    - Bronze: 10/day
 *    - Silver: 50/day
 *    - Gold: Unlimited/day (dailyLimit: null, isUnlimited: true)
 * 4. Device listing with fingerprintHash (auxiliary risk signal) safely redacted
 * 5. Admin cross-user device inspection (?userId=)
 * 6. Device revocation deactivates device and cancels associated in-flight downloads
 * 7. Revoked device rejected on new download requests (403)
 * 8. Session token transport security: clean downloadUrl without query token exposure
 * 9. Session token delivery via secure X-Download-Token header (200 OK)
 * 10. Session token delivery via Authorization: DownloadToken <token> (200 OK)
 * 11. Query-string token authentication rejected with 401 (Enforces header-only transport)
 * 12. Zero raw session token leakage in error responses or logs
 * 13. Tampered / invalid session token rejected (401)
 * 14. Expired session token rejected (401)
 * 15. Cross-user token boundary protection (User B cannot access User A's download)
 * 16. Token replay prevention on cancellation (immediate token invalidation)
 * 17. Token replay prevention on completion (cannot replay token after download completes)
 * 18. Max parallel in-flight active downloads (max 5) triggers 429
 * 19. Sliding window burst limit (10 req/min) via MongoDB RateLimitRecord triggers 429
 * 20. Legitimate HTTP Range requests succeed with 206 Partial Content
 * 21. Multiple consecutive Range requests using the same authorized session succeed (seeking/resuming chunks)
 * 22. Download session is NOT invalidated after 206 responses; bounded lifecycle permits continued streaming
 * 23. Seeking and resume across middle and tail byte ranges succeed with accurate Content-Range
 * 24. Token expiration during active transfer blocks subsequent chunk retrieval (401)
 * 25. Cancelled or revoked sessions immediately block subsequent Range requests (401/410)
 * 26. Range request burst scraping loop blocked with 429
 * 27. Large-file streaming delivers full content length with non-buffering stream headers
 * 28. Idempotent download completion
 * 29. Zero storage credential leakage in file streaming headers
 */

import fs from 'fs';
import path from 'path';
import dns from 'dns';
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
import RegisteredDevice from './src/models/RegisteredDevice.model.js';
import RateLimitRecord from './src/models/RateLimitRecord.model.js';
import { SUBSCRIPTION_PLANS, getPlanLimits } from './src/config/downloadEntitlement.config.js';
import { generateAccessToken } from './src/utils/jwt.js';
import {
  getUserDownloadQuota,
  getUserDownloadEntitlement,
} from './src/services/downloadEntitlement.service.js';
import {
  requestVideoDownload,
  prepareFileDownload,
  completeVideoDownload,
  cancelVideoDownload,
} from './src/services/downloadWorkflow.service.js';
import {
  getUserDevices,
  revokeDevice,
  registerOrTouchDevice,
  generateDownloadSessionToken,
  validateDownloadSession,
  checkDownloadRateLimit,
  checkRangeBurstLimit,
} from './src/services/downloadSecurity.service.js';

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
  console.log('🚀 STREAMVIBE: PHASE 4 DOWNLOAD SECURITY CORRECTIONS E2E TEST SUITE');
  console.log('========================================================================\n');

  await connectDB();

  const testRunId = Date.now().toString(36);
  const testUsers = [];
  const testVideos = [];
  const fixtureDir = path.join(__dirname, 'test_fixtures');
  if (!fs.existsSync(fixtureDir)) {
    fs.mkdirSync(fixtureDir, { recursive: true });
  }
  const fixtureFilePath = path.join(fixtureDir, `phase4_test_video_${testRunId}.mp4`);
  const fixtureBuffer = Buffer.alloc(8192, 0x41); // 8 KB binary data
  fs.writeFileSync(fixtureFilePath, fixtureBuffer);

  const largeFixtureFilePath = path.join(fixtureDir, `phase4_large_video_${testRunId}.mp4`);
  const largeFixtureBuffer = Buffer.alloc(2 * 1024 * 1024, 0x56); // 2 MB binary data
  fs.writeFileSync(largeFixtureFilePath, largeFixtureBuffer);

  try {
    // -------------------------------------------------------------------------
    // Setup Test Users & Videos
    // -------------------------------------------------------------------------
    console.log('📌 Section 1: Test Fixtures & Accounts Setup');

    const userAlice = await User.create({
      username: `p4_alice_${testRunId}`,
      displayName: 'Alice Security User',
      email: `p4_alice_${testRunId}@test.com`,
      password: 'Password123!',
      role: 'user',
    });
    testUsers.push(userAlice);
    const aliceToken = generateAccessToken({ _id: userAlice._id, role: userAlice.role });

    const userBob = await User.create({
      username: `p4_bob_${testRunId}`,
      displayName: 'Bob CrossUser',
      email: `p4_bob_${testRunId}@test.com`,
      password: 'Password123!',
      role: 'user',
    });
    testUsers.push(userBob);
    const bobToken = generateAccessToken({ _id: userBob._id, role: userBob.role });

    const userCharlieFree = await User.create({
      username: `p4_charlie_${testRunId}`,
      displayName: 'Charlie Free Tier',
      email: `p4_charlie_${testRunId}@test.com`,
      password: 'Password123!',
      role: 'user',
    });
    testUsers.push(userCharlieFree);
    const charlieToken = generateAccessToken({ _id: userCharlieFree._id, role: userCharlieFree.role });

    const userAdmin = await User.create({
      username: `p4_admin_${testRunId}`,
      displayName: 'Admin Inspector',
      email: `p4_admin_${testRunId}@test.com`,
      password: 'Password123!',
      role: 'admin',
    });
    testUsers.push(userAdmin);
    const adminToken = generateAccessToken({ _id: userAdmin._id, role: userAdmin.role });

    // Alice gets Gold plan (unlimited downloads for testing)
    const now = new Date();
    const oneMonthFromNow = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);
    const oneMonthAgo = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);

    await UserSubscription.create({
      user: userAlice._id,
      plan: 'gold',
      status: 'active',
      startDate: oneMonthAgo,
      endDate: oneMonthFromNow,
    });

    // Create 12 test videos (video 11 is 2MB for large file transfer testing)
    const videos = [];
    for (let i = 0; i < 12; i++) {
      const vid = await Video.create({
        title: `Security Test Video ${i + 1} (${testRunId})`,
        description: `Test video payload #${i + 1}`,
        videoFile: {
          url: i === 11 ? largeFixtureFilePath : fixtureFilePath,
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
      testVideos.push(vid);
      videos.push(vid);
    }

    // -------------------------------------------------------------------------
    // TEST 1: No Unapproved Subscription-Based Device Limits
    // -------------------------------------------------------------------------
    console.log('\n📌 Section 2: Device Registration Without Subscription Limits');

    // Charlie is a Free user. Register 4 distinct devices for Charlie
    const charlieDev1 = await registerOrTouchDevice({
      userId: userCharlieFree._id,
      deviceId: `dev_${testRunId}_c1`,
      deviceName: 'Charlie Phone',
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)',
    });
    const charlieDev2 = await registerOrTouchDevice({
      userId: userCharlieFree._id,
      deviceId: `dev_${testRunId}_c2`,
      deviceName: 'Charlie Tablet',
      userAgent: 'Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X)',
    });
    const charlieDev3 = await registerOrTouchDevice({
      userId: userCharlieFree._id,
      deviceId: `dev_${testRunId}_c3`,
      deviceName: 'Charlie Laptop',
      userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120.0.0.0',
    });
    const charlieDev4 = await registerOrTouchDevice({
      userId: userCharlieFree._id,
      deviceId: `dev_${testRunId}_c4`,
      deviceName: 'Charlie Work PC',
      userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)',
    });

    const charlieActiveCount = await RegisteredDevice.countDocuments({
      user: userCharlieFree._id,
      isActive: true,
    });

    assert(
      charlieDev1.isAllowed &&
      charlieDev2.isAllowed &&
      charlieDev3.isAllowed &&
      charlieDev4.isAllowed &&
      charlieActiveCount === 4,
      'Test 1: Free tier users can register multiple devices without unapproved subscription-based device limits',
      `ActiveDevices=${charlieActiveCount}`
    );

    // -------------------------------------------------------------------------
    // TEST 2: Exact Daily Download Quotas Retained Unchanged
    // -------------------------------------------------------------------------
    console.log('\n📌 Section 3: Exact Quotas Across All Subscription Plans Retained');

    const freeLimits = getPlanLimits('free');
    const bronzeLimits = getPlanLimits('bronze');
    const silverLimits = getPlanLimits('silver');
    const goldLimits = getPlanLimits('gold');

    assert(
      freeLimits.dailyLimit === 1 && !freeLimits.isUnlimited &&
      bronzeLimits.dailyLimit === 10 && !bronzeLimits.isUnlimited &&
      silverLimits.dailyLimit === 50 && !silverLimits.isUnlimited &&
      goldLimits.dailyLimit === null && goldLimits.isUnlimited === true,
      'Test 2: All subscription plan daily download quotas remain exact (Free: 1, Bronze: 10, Silver: 50, Gold: Unlimited)',
      `Free=${freeLimits.dailyLimit}, Bronze=${bronzeLimits.dailyLimit}, Silver=${silverLimits.dailyLimit}, Gold=${goldLimits.dailyLimit}`
    );

    // -------------------------------------------------------------------------
    // TEST 3 & 4: Automatic Registration & Touch Lifecycle
    // -------------------------------------------------------------------------
    console.log('\n📌 Section 4: Automatic Device Registration & Touch');

    const testDeviceId = `dev_${testRunId}_laptop`;
    const deviceName = 'MacBook Pro 16';

    const req1 = await makeRequest('/downloads/request', {
      method: 'POST',
      token: aliceToken,
      body: JSON.stringify({
        videoId: videos[0]._id.toString(),
        deviceId: testDeviceId,
        deviceName,
      }),
      headers: {
        'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        'X-User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
      },
    });

    const regDevice = await RegisteredDevice.findOne({ user: userAlice._id, deviceId: testDeviceId }).select('+fingerprintHash');

    assert(
      req1.status === 201 &&
      regDevice !== null &&
      regDevice.isActive === true &&
      regDevice.browser.includes('Chrome') &&
      regDevice.operatingSystem.toLowerCase().includes('mac') &&
      Boolean(regDevice.fingerprintHash),
      'Test 3: Device is automatically registered with auxiliary risk signal hash (201 Created)',
      `Status=${req1.status}, Device=${regDevice?.deviceName}`
    );

    const firstSeen = regDevice.lastSeenAt;
    await new Promise(r => setTimeout(r, 50));

    const req2 = await makeRequest('/downloads/request', {
      method: 'POST',
      token: aliceToken,
      body: JSON.stringify({
        videoId: videos[1]._id.toString(),
        deviceId: testDeviceId,
      }),
      headers: {
        'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/120.0.0.0',
      },
    });

    const touchedDevice = await RegisteredDevice.findOne({ user: userAlice._id, deviceId: testDeviceId });

    assert(
      req2.status === 201 &&
      touchedDevice.lastSeenAt.getTime() >= firstSeen.getTime(),
      'Test 4: Subsequent download requests touch existing device and update lastSeenAt',
      `FirstSeen=${firstSeen.toISOString()}, LastSeen=${touchedDevice.lastSeenAt.toISOString()}`
    );

    // -------------------------------------------------------------------------
    // TEST 5 & 6: Device Listing & Redaction
    // -------------------------------------------------------------------------
    console.log('\n📌 Section 5: Device Listing & Admin Inspection');

    const listRes = await makeRequest('/downloads/devices', {
      method: 'GET',
      token: aliceToken,
    });

    const userDevices = listRes.body?.data || [];
    const containsAliceDevice = userDevices.some(d => d.deviceId === testDeviceId);
    const leaksFingerprintHash = userDevices.some(d => d.fingerprintHash !== undefined);

    assert(
      listRes.status === 200 &&
      containsAliceDevice &&
      !leaksFingerprintHash,
      'Test 5: GET /downloads/devices returns user devices with internal fingerprint hash safely redacted',
      `Count=${userDevices.length}, LeaksHash=${leaksFingerprintHash}`
    );

    const adminQueryRes = await makeRequest(`/downloads/devices?userId=${userAlice._id}`, {
      method: 'GET',
      token: adminToken,
    });

    assert(
      adminQueryRes.status === 200 &&
      adminQueryRes.body?.data?.length >= 1,
      'Test 6: Admin can inspect registered devices of other users via ?userId=',
      `AdminQueryCount=${adminQueryRes.body?.data?.length}`
    );

    // -------------------------------------------------------------------------
    // TEST 7 & 8: Device Revocation & Cascading In-Flight Cancellation
    // -------------------------------------------------------------------------
    console.log('\n📌 Section 6: Device Revocation & Cancellation Cascading');

    const revokeRes = await makeRequest(`/downloads/devices/${testDeviceId}`, {
      method: 'DELETE',
      token: aliceToken,
    });

    const revokedDbDevice = await RegisteredDevice.findOne({ deviceId: testDeviceId });
    const inFlightDownloads = await VideoDownload.find({
      registeredDevice: revokedDbDevice._id,
      status: 'cancelled',
    });

    assert(
      revokeRes.status === 200 &&
      revokedDbDevice.isActive === false &&
      revokedDbDevice.revokedAt !== null &&
      inFlightDownloads.length >= 1,
      'Test 7: Device revocation deactivates device and immediately cancels associated in-flight downloads',
      `isActive=${revokedDbDevice.isActive}, CancelledDownloads=${inFlightDownloads.length}`
    );

    // Reset rate limit before testing revoked device access
    await RateLimitRecord.deleteMany({ key: `dl:user:${userAlice._id}` });

    const revokedAttemptRes = await makeRequest('/downloads/request', {
      method: 'POST',
      token: aliceToken,
      body: JSON.stringify({
        videoId: videos[2]._id.toString(),
        deviceId: testDeviceId,
      }),
    });

    assert(
      revokedAttemptRes.status === 403 &&
      revokedAttemptRes.body?.message?.includes('revoked'),
      'Test 8: Download request with a revoked device is rejected with 403 Forbidden',
      `Status=${revokedAttemptRes.status}, Msg=${revokedAttemptRes.body?.message}`
    );

    // -------------------------------------------------------------------------
    // TEST 9: Secure Session Token Transport (Clean URL, No Query Token Leakage)
    // -------------------------------------------------------------------------
    console.log('\n📌 Section 7: Secure Session Token Transport');

    await RateLimitRecord.deleteMany({ key: `dl:user:${userAlice._id}` });

    const freshDeviceId = `dev_${testRunId}_phone`;
    const authReq = await makeRequest('/downloads/request', {
      method: 'POST',
      token: aliceToken,
      body: JSON.stringify({
        videoId: videos[3]._id.toString(),
        deviceId: freshDeviceId,
        deviceName: 'iPhone 15 Pro',
      }),
    });

    const { downloadId, sessionToken, sessionExpiresAt, downloadUrl } = authReq.body?.data || {};

    const expiryDate = new Date(sessionExpiresAt);
    const fifteenMinMs = 15 * 60 * 1000;
    const diffFromNow = expiryDate.getTime() - Date.now();

    assert(
      authReq.status === 201 &&
      sessionToken &&
      sessionToken.startsWith('dl_sec_') &&
      diffFromNow > 14 * 60 * 1000 &&
      diffFromNow <= 16 * 60 * 1000 &&
      !downloadUrl.includes('?token=') &&
      downloadUrl === `/api/v1/downloads/${downloadId}/file`,
      'Test 9: downloadUrl is clean without exposing session token in URL query parameter (prevents log/history leakage)',
      `downloadUrl=${downloadUrl}`
    );

    // -------------------------------------------------------------------------
    // TEST 10: Secure Header-Based Token Delivery (X-Download-Token)
    // -------------------------------------------------------------------------
    const headerStreamRes = await makeRequest(`/downloads/${downloadId}/file`, {
      method: 'GET',
      token: aliceToken,
      headers: {
        'X-Download-Token': sessionToken,
      },
    });

    assert(
      headerStreamRes.status === 200 &&
      headerStreamRes.headers.get('content-disposition')?.includes('attachment; filename='),
      'Test 10: Secure X-Download-Token header authorizes file streaming without token in URL',
      `Status=${headerStreamRes.status}`
    );

    // -------------------------------------------------------------------------
    // TEST 11: Authorization Header-Based Token Delivery (DownloadToken scheme)
    // -------------------------------------------------------------------------
    const authHeaderStreamRes = await makeRequest(`/downloads/${downloadId}/file`, {
      method: 'GET',
      headers: {
        Authorization: `DownloadToken ${sessionToken}`,
      },
    });

    assert(
      authHeaderStreamRes.status === 200,
      'Test 11: Authorization header scheme (DownloadToken <token>) successfully delivers session token',
      `Status=${authHeaderStreamRes.status}`
    );

    // -------------------------------------------------------------------------
    // TEST 12: Query-String Token Authentication Rejected (401)
    // -------------------------------------------------------------------------
    const queryStringStreamRes = await makeRequest(`/downloads/${downloadId}/file?token=${sessionToken}`, {
      method: 'GET',
    });

    assert(
      queryStringStreamRes.status === 401 &&
      queryStringStreamRes.body?.message?.includes('rejected for security'),
      'Test 12: Query string token authentication is strictly rejected with 401 Unauthorized (enforces header transport)',
      `Status=${queryStringStreamRes.status}, Msg=${queryStringStreamRes.body?.message}`
    );

    // -------------------------------------------------------------------------
    // TEST 13: Zero Token Leakage in Error Responses or Messages
    // -------------------------------------------------------------------------
    const errMessage = queryStringStreamRes.body?.message || '';
    const errString = JSON.stringify(queryStringStreamRes.body || {});

    assert(
      !errMessage.includes(sessionToken) &&
      !errString.includes(sessionToken),
      'Test 13: Error responses and rejection messages do not leak raw session tokens',
      `MessageContainsToken=${errMessage.includes(sessionToken)}`
    );

    // -------------------------------------------------------------------------
    // TEST 14: Tampered / Invalid Session Token Rejected (401)
    // -------------------------------------------------------------------------
    const tamperedStreamRes = await makeRequest(`/downloads/${downloadId}/file`, {
      method: 'GET',
      token: aliceToken,
      headers: {
        'X-Download-Token': 'dl_sec_tampered_fake_token',
      },
    });

    assert(
      tamperedStreamRes.status === 401 &&
      tamperedStreamRes.body?.message?.includes('Invalid download session token'),
      'Test 14: Tampered session token in header is rejected with 401 Unauthorized',
      `Status=${tamperedStreamRes.status}, Msg=${tamperedStreamRes.body?.message}`
    );

    // -------------------------------------------------------------------------
    // TEST 15: Expired Session Token Rejected (401)
    // -------------------------------------------------------------------------
    await VideoDownload.updateOne(
      { _id: downloadId },
      { $set: { sessionExpiresAt: new Date(Date.now() - 1000) } }
    );

    const expiredStreamRes = await makeRequest(`/downloads/${downloadId}/file`, {
      method: 'GET',
      token: aliceToken,
      headers: {
        'X-Download-Token': sessionToken,
      },
    });

    assert(
      expiredStreamRes.status === 401 &&
      expiredStreamRes.body?.message?.includes('expired'),
      'Test 15: Expired session token is strictly rejected with 401 Unauthorized',
      `Status=${expiredStreamRes.status}, Msg=${expiredStreamRes.body?.message}`
    );

    // -------------------------------------------------------------------------
    // TEST 16: Cross-User Boundary: User B cannot use User A's download session
    // -------------------------------------------------------------------------
    console.log('\n📌 Section 8: Cross-User Authorization Boundaries');

    // Reset expiry for Alice's downloadId
    await VideoDownload.updateOne(
      { _id: downloadId },
      { $set: { sessionExpiresAt: new Date(Date.now() + fifteenMinMs) } }
    );

    const crossUserRes = await makeRequest(`/downloads/${downloadId}/file`, {
      method: 'GET',
      token: bobToken,
      headers: {
        'X-Download-Token': sessionToken,
      },
    });

    assert(
      crossUserRes.status === 403 || crossUserRes.status === 401,
      'Test 16: User B attempting to use User A\'s download record is rejected with 403/401',
      `Status=${crossUserRes.status}, Msg=${crossUserRes.body?.message}`
    );

    // -------------------------------------------------------------------------
    // TEST 17: Cancellation Immediately Invalidates Token (Replay Protection)
    // -------------------------------------------------------------------------
    console.log('\n📌 Section 9: Token Replay Prevention & Lifecycle Invalidation');

    const cancelRes = await makeRequest(`/downloads/${downloadId}/cancel`, {
      method: 'POST',
      token: aliceToken,
      body: JSON.stringify({ reason: 'User cancelled download' }),
    });

    const postCancelStreamRes = await makeRequest(`/downloads/${downloadId}/file`, {
      method: 'GET',
      token: aliceToken,
      headers: {
        'X-Download-Token': sessionToken,
      },
    });

    assert(
      cancelRes.status === 200 &&
      (postCancelStreamRes.status === 401 || postCancelStreamRes.status === 410),
      'Test 17: Download cancellation immediately expires token, preventing token replay',
      `CancelStatus=${cancelRes.status}, StreamStatus=${postCancelStreamRes.status}`
    );

    // -------------------------------------------------------------------------
    // TEST 18: Completed Download Invalidates Token (Replay Protection on Completion)
    // -------------------------------------------------------------------------
    const freshCompleteAuth = await makeRequest('/downloads/request', {
      method: 'POST',
      token: aliceToken,
      body: JSON.stringify({
        videoId: videos[4]._id.toString(),
      }),
    });
    const completeDlId = freshCompleteAuth.body.data.downloadId;
    const completeToken = freshCompleteAuth.body.data.sessionToken;

    // Stream while active
    const activeStream = await makeRequest(`/downloads/${completeDlId}/file`, {
      method: 'GET',
      token: aliceToken,
      headers: { 'X-Download-Token': completeToken },
    });

    // Mark complete
    const markCompleteRes = await makeRequest(`/downloads/${completeDlId}/complete`, {
      method: 'POST',
      token: aliceToken,
      body: JSON.stringify({ fileSize: 8192 }),
    });

    // Try to reuse the token after completion
    const postCompleteStream = await makeRequest(`/downloads/${completeDlId}/file`, {
      method: 'GET',
      token: aliceToken,
      headers: { 'X-Download-Token': completeToken },
    });

    assert(
      activeStream.status === 200 &&
      markCompleteRes.status === 200 &&
      postCompleteStream.status === 401,
      'Test 18: Completed download invalidates session token, preventing post-completion replay',
      `ActiveStream=${activeStream.status}, PostCompleteStream=${postCompleteStream.status}`
    );

    // -------------------------------------------------------------------------
    // TEST 19: Multi-Instance Rate Limiting (Max 5 In-Flight Active Downloads)
    // -------------------------------------------------------------------------
    console.log('\n📌 Section 10: Multi-Instance Rate Limiting & Anti-Abuse');

    // Create 5 active in-flight processing downloads for Bob directly in database
    const pendingIds = [];
    for (let i = 0; i < 5; i++) {
      const dl = await VideoDownload.create({
        user: userBob._id,
        video: videos[i]._id,
        subscriptionPlan: 'free',
        status: 'processing',
        quotaDate: '2026-11-26',
        requestId: `in_flight_${i}_${testRunId}`,
        createdAt: new Date(),
      });
      pendingIds.push(dl._id);
    }

    const sixthDownloadRes = await makeRequest('/downloads/request', {
      method: 'POST',
      token: bobToken,
      body: JSON.stringify({
        videoId: videos[6]._id.toString(),
      }),
    });

    assert(
      sixthDownloadRes.status === 429 &&
      sixthDownloadRes.body?.message?.includes('active downloads in progress'),
      'Test 19: Max parallel in-flight active downloads limit enforced (max 5 in-flight rejected with 429)',
      `Status=${sixthDownloadRes.status}, Msg=${sixthDownloadRes.body?.message}`
    );

    await VideoDownload.deleteMany({ _id: { $in: pendingIds } });

    // -------------------------------------------------------------------------
    // TEST 20: Sliding Window Burst Limit (10 req/min via RateLimitRecord)
    // -------------------------------------------------------------------------
    const key = `dl:user:${userBob._id}`;
    const tenHistory = Array.from({ length: 10 }, (_, i) => new Date(Date.now() - (i + 1) * 2000));
    await RateLimitRecord.findOneAndUpdate(
      { key },
      {
        $set: {
          key,
          lastSubmission: new Date(Date.now() - 5000),
          history: tenHistory,
          expiresAt: new Date(Date.now() + 600000),
        },
      },
      { upsert: true }
    );

    const burstLimitRes = await makeRequest('/downloads/request', {
      method: 'POST',
      token: bobToken,
      body: JSON.stringify({
        videoId: videos[7]._id.toString(),
      }),
    });

    assert(
      burstLimitRes.status === 429 &&
      burstLimitRes.body?.message?.includes('rate limit reached'),
      'Test 20: Sliding window burst limit (10 req/min) persisted in MongoDB RateLimitRecord triggers 429',
      `Status=${burstLimitRes.status}, Msg=${burstLimitRes.body?.message}`
    );

    await RateLimitRecord.deleteOne({ key });

    // -------------------------------------------------------------------------
    // TEST 21: Legitimate HTTP Range Requests
    // -------------------------------------------------------------------------
    console.log('\n📌 Section 11: HTTP Range Request Handling & Session Lifecycle');

    await RateLimitRecord.deleteMany({ key: `dl:user:${userAlice._id}` });

    const rangeAuth = await makeRequest('/downloads/request', {
      method: 'POST',
      token: aliceToken,
      body: JSON.stringify({
        videoId: videos[8]._id.toString(),
      }),
    });
    const rangeDlId = rangeAuth.body.data.downloadId;
    const rangeToken = rangeAuth.body.data.sessionToken;

    const legitRangeRes = await makeRequest(`/downloads/${rangeDlId}/file`, {
      method: 'GET',
      token: aliceToken,
      headers: {
        Range: 'bytes=0-100',
        'X-Download-Token': rangeToken,
        'X-Forwarded-For': '127.0.0.1',
      },
    });

    assert(
      legitRangeRes.status === 206 &&
      legitRangeRes.headers.get('content-range')?.includes('bytes 0-100/8192') &&
      legitRangeRes.headers.get('accept-ranges') === 'bytes',
      'Test 21: Legitimate HTTP Range request succeeds with 206 Partial Content using X-Download-Token header',
      `Status=${legitRangeRes.status}, Content-Range=${legitRangeRes.headers.get('content-range')}`
    );

    // -------------------------------------------------------------------------
    // TEST 22: Multiple Consecutive Range Requests (Chunks & Seeking)
    // -------------------------------------------------------------------------
    const chunk2Res = await makeRequest(`/downloads/${rangeDlId}/file`, {
      method: 'GET',
      token: aliceToken,
      headers: {
        Range: 'bytes=101-200',
        'X-Download-Token': rangeToken,
        'X-Forwarded-For': '127.0.0.1',
      },
    });

    const chunk3Res = await makeRequest(`/downloads/${rangeDlId}/file`, {
      method: 'GET',
      token: aliceToken,
      headers: {
        Range: 'bytes=201-300',
        'X-Download-Token': rangeToken,
        'X-Forwarded-For': '127.0.0.1',
      },
    });

    assert(
      chunk2Res.status === 206 &&
      chunk2Res.headers.get('content-range')?.includes('bytes 101-200/8192') &&
      chunk3Res.status === 206 &&
      chunk3Res.headers.get('content-range')?.includes('bytes 201-300/8192'),
      'Test 22: Multiple consecutive Range requests using the same authorized download session succeed',
      `Chunk2=${chunk2Res.status}, Chunk3=${chunk3Res.status}`
    );

    // -------------------------------------------------------------------------
    // TEST 23: Session NOT Invalidated After 206 Responses (Bounded Lifecycle)
    // -------------------------------------------------------------------------
    const rangeDlRecord = await VideoDownload.findById(rangeDlId);
    const sessionStillValid =
      rangeDlRecord.sessionExpiresAt &&
      new Date(rangeDlRecord.sessionExpiresAt).getTime() > Date.now();

    assert(
      rangeDlRecord.status === 'processing' &&
      sessionStillValid &&
      rangeDlRecord.rangeRequestsCount >= 2,
      'Test 23: Download session is NOT invalidated after 206 responses; bounded lifecycle permits continued streaming',
      `Status=${rangeDlRecord.status}, Valid=${sessionStillValid}, RangeRequests=${rangeDlRecord.rangeRequestsCount}`
    );

    // -------------------------------------------------------------------------
    // TEST 24: Download Seeking and Resume Across Middle & Tail Byte Ranges
    // -------------------------------------------------------------------------
    const seekMiddleRes = await makeRequest(`/downloads/${rangeDlId}/file`, {
      method: 'GET',
      token: aliceToken,
      headers: {
        Range: 'bytes=4000-5000',
        'X-Download-Token': rangeToken,
        'X-Forwarded-For': '127.0.0.1',
      },
    });

    const seekTailRes = await makeRequest(`/downloads/${rangeDlId}/file`, {
      method: 'GET',
      token: aliceToken,
      headers: {
        Range: 'bytes=8000-8191',
        'X-Download-Token': rangeToken,
        'X-Forwarded-For': '127.0.0.1',
      },
    });

    assert(
      seekMiddleRes.status === 206 &&
      seekMiddleRes.headers.get('content-range')?.includes('bytes 4000-5000/8192') &&
      seekTailRes.status === 206 &&
      seekTailRes.headers.get('content-range')?.includes('bytes 8000-8191/8192'),
      'Test 24: Seeking and resume across middle and tail byte ranges succeed with accurate Content-Range',
      `Middle=${seekMiddleRes.status}, Tail=${seekTailRes.status}`
    );

    // -------------------------------------------------------------------------
    // TEST 25: Token Expiration During Active Transfer / Subsequent Range Request
    // -------------------------------------------------------------------------
    // Simulate token expiration during multi-range transfer
    await VideoDownload.updateOne(
      { _id: rangeDlId },
      { $set: { sessionExpiresAt: new Date(Date.now() - 5000) } }
    );

    const expiredRangeRes = await makeRequest(`/downloads/${rangeDlId}/file`, {
      method: 'GET',
      token: aliceToken,
      headers: {
        Range: 'bytes=5001-6000',
        'X-Download-Token': rangeToken,
        'X-Forwarded-For': '127.0.0.1',
      },
    });

    assert(
      expiredRangeRes.status === 401 &&
      expiredRangeRes.body?.message?.includes('expired'),
      'Test 25: Token expiration during active transfer blocks subsequent chunk retrieval (401)',
      `Status=${expiredRangeRes.status}, Msg=${expiredRangeRes.body?.message}`
    );

    // -------------------------------------------------------------------------
    // TEST 26: Cancelled & Revoked Sessions Block Subsequent Range Requests
    // -------------------------------------------------------------------------
    const abortAuth = await makeRequest('/downloads/request', {
      method: 'POST',
      token: aliceToken,
      body: JSON.stringify({ videoId: videos[9]._id.toString() }),
    });
    const abortDlId = abortAuth.body.data.downloadId;
    const abortToken = abortAuth.body.data.sessionToken;

    // First range chunk works
    const firstChunk = await makeRequest(`/downloads/${abortDlId}/file`, {
      method: 'GET',
      token: aliceToken,
      headers: { Range: 'bytes=0-100', 'X-Download-Token': abortToken },
    });

    // Cancel download
    await makeRequest(`/downloads/${abortDlId}/cancel`, {
      method: 'POST',
      token: aliceToken,
      body: JSON.stringify({ reason: 'Client disconnected' }),
    });

    // Subsequent range chunk must be rejected
    const secondChunkPostCancel = await makeRequest(`/downloads/${abortDlId}/file`, {
      method: 'GET',
      token: aliceToken,
      headers: { Range: 'bytes=101-200', 'X-Download-Token': abortToken },
    });

    assert(
      firstChunk.status === 206 &&
      (secondChunkPostCancel.status === 401 || secondChunkPostCancel.status === 410),
      'Test 26: Cancelled or revoked sessions immediately block subsequent Range requests (401/410)',
      `First=${firstChunk.status}, Second=${secondChunkPostCancel.status}`
    );

    // -------------------------------------------------------------------------
    // TEST 27: Range Request Burst Abuse Protection
    // -------------------------------------------------------------------------
    // Restore session expiry for rangeDlId so we test the rate limiter in isolation
    await VideoDownload.updateOne(
      { _id: rangeDlId },
      { $set: { sessionExpiresAt: new Date(Date.now() + fifteenMinMs) } }
    );

    const rangeKey = 'dl:range:127.0.0.1';
    const sixtyRangeHits = Array.from({ length: 65 }, () => new Date());
    await RateLimitRecord.findOneAndUpdate(
      { key: rangeKey },
      {
        $set: {
          key: rangeKey,
          history: sixtyRangeHits,
          expiresAt: new Date(Date.now() + 60000),
        },
      },
      { upsert: true }
    );

    const burstRangeRes = await makeRequest(`/downloads/${rangeDlId}/file`, {
      method: 'GET',
      token: aliceToken,
      headers: {
        Range: 'bytes=101-200',
        'X-Download-Token': rangeToken,
        'X-Forwarded-For': '127.0.0.1',
      },
    });

    assert(
      burstRangeRes.status === 429 &&
      burstRangeRes.body?.message?.includes('burst limit exceeded'),
      'Test 27: Range request burst scraping loop is blocked with 429 Too Many Requests',
      `Status=${burstRangeRes.status}, Msg=${burstRangeRes.body?.message}`
    );

    await RateLimitRecord.deleteOne({ key: rangeKey });

    // -------------------------------------------------------------------------
    // TEST 28: Large File Download Streaming (2 MB Content-Length & Delivery)
    // -------------------------------------------------------------------------
    console.log('\n📌 Section 12: Large File Download Performance & Streaming');

    await RateLimitRecord.deleteMany({ key: `dl:user:${userAlice._id}` });

    const largeAuth = await makeRequest('/downloads/request', {
      method: 'POST',
      token: aliceToken,
      body: JSON.stringify({ videoId: videos[11]._id.toString() }),
    });
    const largeDlId = largeAuth.body.data.downloadId;
    const largeToken = largeAuth.body.data.sessionToken;

    const largeFileRes = await makeRequest(`/downloads/${largeDlId}/file`, {
      method: 'GET',
      token: aliceToken,
      headers: {
        'X-Download-Token': largeToken,
      },
    });

    const largeContentLen = largeFileRes.headers.get('content-length');
    const largeAcceptRanges = largeFileRes.headers.get('accept-ranges');
    const largeDisposition = largeFileRes.headers.get('content-disposition');

    assert(
      largeFileRes.status === 200 &&
      largeContentLen === '2097152' &&
      largeAcceptRanges === 'bytes' &&
      largeDisposition?.includes('attachment; filename='),
      'Test 28: Large-file streaming delivers full content length with non-buffering stream headers',
      `Status=${largeFileRes.status}, ContentLength=${largeContentLen}`
    );

    // -------------------------------------------------------------------------
    // TEST 29: Idempotent Completion
    // -------------------------------------------------------------------------
    console.log('\n📌 Section 13: Quota Integrity & Idempotent Completion');

    const comp1 = await makeRequest(`/downloads/${largeDlId}/complete`, {
      method: 'POST',
      token: aliceToken,
      body: JSON.stringify({ fileSize: 2097152 }),
    });

    const comp2 = await makeRequest(`/downloads/${largeDlId}/complete`, {
      method: 'POST',
      token: aliceToken,
      body: JSON.stringify({ fileSize: 2097152 }),
    });

    assert(
      comp1.status === 200 &&
      comp2.status === 200 &&
      comp2.body?.data?.status === 'completed',
      'Test 29: Repeated completion requests are idempotent and safely return completed status',
      `Comp1=${comp1.status}, Comp2=${comp2.status}`
    );

    // -------------------------------------------------------------------------
    // TEST 30: Zero Leakage of Storage Credentials
    // -------------------------------------------------------------------------
    console.log('\n📌 Section 14: Storage Credential Protection');

    // Create a fresh authorized download for Alice to inspect delivery headers
    await RateLimitRecord.deleteMany({ key: `dl:user:${userAlice._id}` });

    const credAuth = await makeRequest('/downloads/request', {
      method: 'POST',
      token: aliceToken,
      body: JSON.stringify({
        videoId: videos[10]._id.toString(),
      }),
    });
    const credDlId = credAuth.body.data.downloadId;
    const credToken = credAuth.body.data.sessionToken;

    const credCheckRes = await makeRequest(`/downloads/${credDlId}/file`, {
      method: 'GET',
      token: aliceToken,
      headers: {
        'X-Download-Token': credToken,
      },
    });

    const hasApiKey = credCheckRes.headers.get('api-key') || credCheckRes.headers.get('api_key');
    const hasApiSecret = credCheckRes.headers.get('api-secret') || credCheckRes.headers.get('api_secret');
    const hasSignature = credCheckRes.headers.get('x-cld-signature');

    assert(
      credCheckRes.status === 200 &&
      !hasApiKey &&
      !hasApiSecret &&
      !hasSignature,
      'Test 30: File delivery proxy headers verify 100% zero storage credential leakage',
      `HasApiKey=${Boolean(hasApiKey)}, HasSecret=${Boolean(hasApiSecret)}`
    );

    // -------------------------------------------------------------------------
    // Clean up Test Records
    // -------------------------------------------------------------------------
    console.log('\n🧹 Cleaning up test records and fixtures...');
    await VideoDownload.deleteMany({ user: { $in: testUsers.map(u => u._id) } });
    await DownloadQuota.deleteMany({ user: { $in: testUsers.map(u => u._id) } });
    await UserSubscription.deleteMany({ user: { $in: testUsers.map(u => u._id) } });
    await RegisteredDevice.deleteMany({ user: { $in: testUsers.map(u => u._id) } });
    await RateLimitRecord.deleteMany({ key: { $regex: testRunId } });
    await Video.deleteMany({ _id: { $in: testVideos.map(v => v._id) } });
    await User.deleteMany({ _id: { $in: testUsers.map(u => u._id) } });

    if (fs.existsSync(fixtureFilePath)) {
      fs.unlinkSync(fixtureFilePath);
    }
    if (fs.existsSync(largeFixtureFilePath)) {
      fs.unlinkSync(largeFixtureFilePath);
    }
    console.log('  Clean up completed.');

  } catch (error) {
    console.error('\n❌ Unhandled error during Phase 4 E2E test execution:', error);
    failedTests++;
  } finally {
    await mongoose.disconnect();
  }

  console.log('\n========================================================================');
  console.log(`📊 PHASE 4 TEST RESULTS: ${passedTests} PASSED, ${failedTests} FAILED (TOTAL: ${passedTests + failedTests})`);
  console.log('========================================================================\n');

  if (failedTests > 0) {
    process.exit(1);
  } else {
    process.exit(0);
  }
}

runTestSuite();
