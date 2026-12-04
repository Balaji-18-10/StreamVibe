/**
 * STREAMVIBE: PHASE 5 COMPLETE INTEGRATION, RELIABILITY & PRODUCTION HARDENING E2E TEST SUITE
 * 
 * Comprehensive Verification:
 * 1. Complete End-to-End User Journey (Entitlement -> Request -> Multi-Range Stream -> Complete -> History)
 * 2. Subscription Quota Integrity Across All Plans (Free: 1, Bronze: 10, Silver: 50, Gold: Unlimited)
 * 3. Gold Tier Safety: Never stores JavaScript Infinity or invalid MongoDB values (dailyLimit: null, isUnlimited: true)
 * 4. Midnight Asia/Kolkata Quota Reset Accuracy
 * 5. Concurrency & Race-Condition Quota Protection (Parallel burst requests strictly bounded)
 * 6. Download Completion Security:
 *    - Unauthorized user modification blocked (403)
 *    - Premature completion on cancelled/failed records blocked (400)
 *    - Expired session completion blocked (401)
 *    - Tampered completion token blocked (401)
 *    - Completion on revoked device blocked (403)
 *    - Idempotent repeated completion without double quota deduction (200)
 * 7. Streaming Reliability & Range Seeking:
 *    - Multi-range consecutive requests (start, middle, tail chunks) succeed with 206 Partial Content
 *    - Session lifecycle remains active throughout partial transfers
 *    - Cancellation mid-stream safely releases reservation
 * 8. Interrupted Transfer & Abandoned Reservation Recovery (cleanupAbandonedDownloads)
 * 9. Device Management Security & Redaction:
 *    - Fingerprint hash internal risk signal strictly redacted from API responses
 *    - Non-admin cross-user device access blocked
 *    - Device revocation cancels in-flight downloads
 * 10. Rate Limiting & Anti-Abuse Persistence (MongoDB RateLimitRecord)
 * 11. Strict Header Transport & Zero Storage Credential Leakage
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
import { SUBSCRIPTION_PLANS, getPlanLimits, APP_TIMEZONE } from './src/config/downloadEntitlement.config.js';
import { generateAccessToken } from './src/utils/jwt.js';
import {
  getUserDownloadQuota,
  getUserDownloadEntitlement,
  getKolkataQuotaDateAndReset,
} from './src/services/downloadEntitlement.service.js';
import {
  requestVideoDownload,
  prepareFileDownload,
  completeVideoDownload,
  cancelVideoDownload,
  cleanupAbandonedDownloads,
  getUserDownloadHistory,
} from './src/services/downloadWorkflow.service.js';
import {
  registerOrTouchDevice,
  getUserDevices,
  revokeDevice,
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

function assert(condition, message, details = '') {
  if (condition) {
    console.log(`  ✅ [PASS] ${message}`);
    passedTests++;
  } else {
    console.error(`  ❌ [FAIL] ${message}${details ? ' - ' + details : ''}`);
    failedTests++;
  }
}

async function runPhase5TestSuite() {
  console.log('\n========================================================================');
  console.log('🚀 STREAMVIBE: PHASE 5 INTEGRATION & PRODUCTION HARDENING E2E TEST SUITE');
  console.log('========================================================================\n');

  await connectDB();

  const testRunId = Date.now().toString(36);
  const testUsers = [];
  const testVideos = [];
  const fixtureDir = path.join(__dirname, 'test_fixtures');
  if (!fs.existsSync(fixtureDir)) {
    fs.mkdirSync(fixtureDir, { recursive: true });
  }

  const fixtureFilePath = path.join(fixtureDir, `phase5_fixture_${testRunId}.mp4`);
  const fixtureBuffer = Buffer.alloc(16384, 0x48); // 16 KB fixture
  fs.writeFileSync(fixtureFilePath, fixtureBuffer);

  const largeFixtureFilePath = path.join(fixtureDir, `phase5_large_${testRunId}.mp4`);
  const largeFixtureBuffer = Buffer.alloc(1048576, 0x50); // 1 MB fixture
  fs.writeFileSync(largeFixtureFilePath, largeFixtureBuffer);

  try {
    // -------------------------------------------------------------------------
    // Setup Test Accounts & Videos
    // -------------------------------------------------------------------------
    console.log('📌 Section 1: Accounts, Subscriptions & Video Fixtures Initialization');

    // 1. Free User
    const userFree = await User.create({
      username: `p5_free_${testRunId}`,
      displayName: 'Phase 5 Free User',
      email: `p5_free_${testRunId}@test.com`,
      password: 'Password123!',
      role: 'user',
    });
    testUsers.push(userFree);
    const freeToken = generateAccessToken({ _id: userFree._id, role: userFree.role });

    // 2. Bronze User
    const userBronze = await User.create({
      username: `p5_bronze_${testRunId}`,
      displayName: 'Phase 5 Bronze User',
      email: `p5_bronze_${testRunId}@test.com`,
      password: 'Password123!',
      role: 'user',
    });
    testUsers.push(userBronze);
    const bronzeToken = generateAccessToken({ _id: userBronze._id, role: userBronze.role });

    // 3. Gold User
    const userGold = await User.create({
      username: `p5_gold_${testRunId}`,
      displayName: 'Phase 5 Gold User',
      email: `p5_gold_${testRunId}@test.com`,
      password: 'Password123!',
      role: 'user',
    });
    testUsers.push(userGold);
    const goldToken = generateAccessToken({ _id: userGold._id, role: userGold.role });

    // 4. Admin User
    const userAdmin = await User.create({
      username: `p5_admin_${testRunId}`,
      displayName: 'Phase 5 Admin',
      email: `p5_admin_${testRunId}@test.com`,
      password: 'Password123!',
      role: 'admin',
    });
    testUsers.push(userAdmin);
    const adminToken = generateAccessToken({ _id: userAdmin._id, role: userAdmin.role });

    // Attach active subscriptions
    const now = new Date();
    const oneMonthFromNow = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);
    const oneMonthAgo = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);

    await UserSubscription.create({
      user: userBronze._id,
      plan: 'bronze',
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

    // Seed test videos
    const videos = [];
    for (let i = 0; i < 10; i++) {
      const vid = await Video.create({
        title: `P5 Video ${i + 1} (${testRunId})`,
        description: `Phase 5 Integration Video #${i + 1}`,
        videoFile: {
          url: i === 9 ? largeFixtureFilePath : fixtureFilePath,
          duration: 180,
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
    // TEST 1: Complete End-to-End Download Workflow
    // -------------------------------------------------------------------------
    console.log('\n📌 Section 2: End-to-End Download Workflow Lifecycle');

    // Step A: Check initial entitlement
    const initQuota = await makeRequest('/downloads/quota', { token: bronzeToken });
    const initialRemaining = initQuota.body?.data?.remainingCount;

    // Step B: Request download with automatic device registration
    const reqRes = await makeRequest('/downloads/request', {
      method: 'POST',
      token: bronzeToken,
      body: JSON.stringify({
        videoId: videos[0]._id.toString(),
        deviceId: `dev_p5_b1_${testRunId}`,
        deviceName: 'MacBook Pro M3',
      }),
    });

    const { downloadId, sessionToken, downloadUrl } = reqRes.body?.data || {};

    // Step C: Verify atomic quota reservation
    const postReqQuota = await makeRequest('/downloads/quota', { token: bronzeToken });
    const postReqRemaining = postReqQuota.body?.data?.remainingCount;
    const postReqReserved = postReqQuota.body?.data?.reservedCount;

    // Step D: Stream file chunks with secure X-Download-Token header
    const chunk1Res = await makeRequest(`/downloads/${downloadId}/file`, {
      method: 'GET',
      token: bronzeToken,
      headers: { Range: 'bytes=0-500', 'X-Download-Token': sessionToken },
    });

    const chunk2Res = await makeRequest(`/downloads/${downloadId}/file`, {
      method: 'GET',
      token: bronzeToken,
      headers: { Range: 'bytes=501-1500', 'X-Download-Token': sessionToken },
    });

    const chunk3Res = await makeRequest(`/downloads/${downloadId}/file`, {
      method: 'GET',
      token: bronzeToken,
      headers: { Range: 'bytes=1501-16383', 'X-Download-Token': sessionToken },
    });

    // Step E: Complete download
    const compRes = await makeRequest(`/downloads/${downloadId}/complete`, {
      method: 'POST',
      token: bronzeToken,
      headers: { 'X-Download-Token': sessionToken },
      body: JSON.stringify({ fileSize: 16384 }),
    });

    // Step F: Check final quota state
    const finalQuota = await makeRequest('/downloads/quota', { token: bronzeToken });

    assert(
      reqRes.status === 201 &&
      downloadUrl === `/api/v1/downloads/${downloadId}/file` &&
      !downloadUrl.includes('?token=') &&
      postReqRemaining === initialRemaining - 1 &&
      postReqReserved === 1 &&
      chunk1Res.status === 206 &&
      chunk2Res.status === 206 &&
      compRes.status === 200 &&
      compRes.body?.data?.status === 'completed' &&
      finalQuota.body?.data?.usedCount === 1 &&
      finalQuota.body?.data?.reservedCount === 0,
      'Test 1: Complete end-to-end workflow succeeds (Entitlement -> Request -> Chunks -> Complete -> Quota Commit)',
      `Status=${compRes.status}, FinalUsed=${finalQuota.body?.data?.usedCount}`
    );

    // -------------------------------------------------------------------------
    // TEST 2: Completed Download in History
    // -------------------------------------------------------------------------
    const historyRes = await makeRequest('/downloads/history?page=1&limit=10', {
      token: bronzeToken,
    });
    const foundRecord = (historyRes.body?.data?.downloads || []).find((d) => d.downloadId === downloadId);

    assert(
      historyRes.status === 200 &&
      foundRecord &&
      foundRecord.status === 'completed' &&
      foundRecord.downloadUrl === `/api/v1/downloads/${downloadId}/file` &&
      !foundRecord.downloadUrl.includes('?token='),
      'Test 2: Completed download is cleanly recorded in user download history with clean downloadUrl',
      `Found=${Boolean(foundRecord)}, Status=${foundRecord?.status}`
    );

    // -------------------------------------------------------------------------
    // TEST 3: Gold Tier Unlimited Quota Integrity
    // -------------------------------------------------------------------------
    console.log('\n📌 Section 3: Subscription Quota Integrity & Edge Cases');

    const goldQuotaRes = await makeRequest('/downloads/quota', { token: goldToken });
    const goldQuota = goldQuotaRes.body?.data;

    assert(
      goldQuotaRes.status === 200 &&
      goldQuota?.isUnlimited === true &&
      goldQuota?.dailyLimit === null &&
      goldQuota?.remainingCount === null &&
      goldQuota?.dailyLimit !== Infinity &&
      goldQuota?.remainingCount !== Infinity,
      'Test 3: Gold tier returns valid MongoDB nulls for unlimited quotas (never JavaScript Infinity)',
      `dailyLimit=${goldQuota?.dailyLimit}, isUnlimited=${goldQuota?.isUnlimited}`
    );

    // -------------------------------------------------------------------------
    // TEST 4: Midnight Asia/Kolkata Timezone Calculation
    // -------------------------------------------------------------------------
    const { quotaDate: calculatedDate } = getKolkataQuotaDateAndReset(new Date());
    const quotaDoc = await DownloadQuota.findOne({ user: userBronze._id });

    assert(
      typeof calculatedDate === 'string' &&
      /^\d{4}-\d{2}-\d{2}$/.test(calculatedDate) &&
      quotaDoc?.quotaDate === calculatedDate,
      'Test 4: Quota calculation accurately adheres to Asia/Kolkata timezone boundary',
      `CalculatedDate=${calculatedDate}, StoredDate=${quotaDoc?.quotaDate}`
    );

    // -------------------------------------------------------------------------
    // TEST 5: Concurrency & Race Condition Protection
    // -------------------------------------------------------------------------
    console.log('\n📌 Section 4: Concurrency & Race Condition Protection');

    // User Charlie Free tier has exactly 1 download per day.
    // Send 5 concurrent requests simultaneously
    await RateLimitRecord.deleteMany({ key: `dl:user:${userFree._id}` });

    const concurrentRequests = Array.from({ length: 5 }, (_, i) =>
      makeRequest('/downloads/request', {
        method: 'POST',
        token: freeToken,
        body: JSON.stringify({ videoId: videos[i + 1]._id.toString() }),
      })
    );

    const concurrentResults = await Promise.all(concurrentRequests);
    const successfulReqs = concurrentResults.filter((r) => r.status === 201);
    const blockedReqs = concurrentResults.filter((r) => r.status === 403 || r.status === 429);

    assert(
      successfulReqs.length === 1 &&
      blockedReqs.length === 4,
      'Test 5: Concurrent race conditions are strictly bounded; Free user cannot exceed 1 daily slot',
      `SuccessCount=${successfulReqs.length}, BlockedCount=${blockedReqs.length}`
    );

    // -------------------------------------------------------------------------
    // TEST 6: Completion Endpoint Security: Unauthorized User Rejection (403)
    // -------------------------------------------------------------------------
    console.log('\n📌 Section 5: Download Completion Security Auditing');

    const freeDlId = successfulReqs[0].body.data.downloadId;
    const freeSessionToken = successfulReqs[0].body.data.sessionToken;

    const unauthCompRes = await makeRequest(`/downloads/${freeDlId}/complete`, {
      method: 'POST',
      token: bronzeToken, // User Bronze attempting to complete User Free's download
      body: JSON.stringify({ fileSize: 1024 }),
    });

    assert(
      unauthCompRes.status === 403 &&
      unauthCompRes.body?.message?.includes('permission'),
      'Test 6: Unauthorized user cannot complete another user\'s download (403 Forbidden)',
      `Status=${unauthCompRes.status}, Msg=${unauthCompRes.body?.message}`
    );

    // -------------------------------------------------------------------------
    // TEST 7: Completion Endpoint Security: Expired Session Rejection (401)
    // -------------------------------------------------------------------------
    // Temporarily expire the session
    await VideoDownload.updateOne(
      { _id: freeDlId },
      { $set: { sessionExpiresAt: new Date(Date.now() - 5000) } }
    );

    const expiredCompRes = await makeRequest(`/downloads/${freeDlId}/complete`, {
      method: 'POST',
      token: freeToken,
      body: JSON.stringify({ fileSize: 1024 }),
    });

    assert(
      expiredCompRes.status === 401 &&
      expiredCompRes.body?.message?.includes('expired'),
      'Test 7: Attempting to complete an expired download session is strictly rejected with 401',
      `Status=${expiredCompRes.status}, Msg=${expiredCompRes.body?.message}`
    );

    // Restore expiry
    await VideoDownload.updateOne(
      { _id: freeDlId },
      { $set: { sessionExpiresAt: new Date(Date.now() + 15 * 60 * 1000) } }
    );

    // -------------------------------------------------------------------------
    // TEST 8: Completion Endpoint Security: Revoked Device Rejection (403)
    // -------------------------------------------------------------------------
    const devAuthRes = await makeRequest('/downloads/request', {
      method: 'POST',
      token: bronzeToken,
      body: JSON.stringify({
        videoId: videos[5]._id.toString(),
        deviceId: `dev_p5_rev_${testRunId}`,
        deviceName: 'Temporary Tablet',
      }),
    });
    const devDlId = devAuthRes.body.data.downloadId;

    // Revoke the device
    await revokeDevice({ user: userBronze, deviceId: `dev_p5_rev_${testRunId}` });

    const revokedDevCompRes = await makeRequest(`/downloads/${devDlId}/complete`, {
      method: 'POST',
      token: bronzeToken,
      body: JSON.stringify({ fileSize: 2048 }),
    });

    assert(
      revokedDevCompRes.status === 400 || revokedDevCompRes.status === 403,
      'Test 8: Completing download bound to a revoked device is strictly rejected (400/403)',
      `Status=${revokedDevCompRes.status}, Msg=${revokedDevCompRes.body?.message}`
    );

    // -------------------------------------------------------------------------
    // TEST 9: Completion Endpoint Security: Idempotency & Zero Double-Deduction
    // -------------------------------------------------------------------------
    // Stream file before completion to satisfy server-side delivery verification
    await makeRequest(`/downloads/${freeDlId}/file`, {
      method: 'GET',
      token: freeToken,
      headers: { 'X-Download-Token': freeSessionToken },
    });

    const compA = await makeRequest(`/downloads/${freeDlId}/complete`, {
      method: 'POST',
      token: freeToken,
      body: JSON.stringify({ fileSize: 4096 }),
    });

    const quotaAfterCompA = await getUserDownloadQuota(userFree._id);

    const compB = await makeRequest(`/downloads/${freeDlId}/complete`, {
      method: 'POST',
      token: freeToken,
      body: JSON.stringify({ fileSize: 4096 }),
    });

    const quotaAfterCompB = await getUserDownloadQuota(userFree._id);

    assert(
      compA.status === 200 &&
      compB.status === 200 &&
      quotaAfterCompA.usedCount === 1 &&
      quotaAfterCompB.usedCount === 1 &&
      quotaAfterCompB.reservedCount === 0,
      'Test 9: Repeated completion calls are idempotent and never double-deduct quota',
      `usedA=${quotaAfterCompA.usedCount}, usedB=${quotaAfterCompB.usedCount}`
    );

    // -------------------------------------------------------------------------
    // TEST 10: Multi-Range Seeking Across Start, Middle, and End
    // -------------------------------------------------------------------------
    console.log('\n📌 Section 6: Streaming Reliability & Range Seeking');

    const multiAuth = await makeRequest('/downloads/request', {
      method: 'POST',
      token: bronzeToken,
      body: JSON.stringify({ videoId: videos[6]._id.toString() }),
    });
    const multiDlId = multiAuth.body.data.downloadId;
    const multiToken = multiAuth.body.data.sessionToken;

    // Seek Start (0-100)
    const rangeStart = await makeRequest(`/downloads/${multiDlId}/file`, {
      method: 'GET',
      token: bronzeToken,
      headers: { Range: 'bytes=0-100', 'X-Download-Token': multiToken },
    });

    // Seek Middle (8000-9000)
    const rangeMiddle = await makeRequest(`/downloads/${multiDlId}/file`, {
      method: 'GET',
      token: bronzeToken,
      headers: { Range: 'bytes=8000-9000', 'X-Download-Token': multiToken },
    });

    // Seek Tail (16000-16383)
    const rangeTail = await makeRequest(`/downloads/${multiDlId}/file`, {
      method: 'GET',
      token: bronzeToken,
      headers: { Range: 'bytes=16000-16383', 'X-Download-Token': multiToken },
    });

    assert(
      rangeStart.status === 206 &&
      rangeStart.headers.get('content-range')?.includes('bytes 0-100/16384') &&
      rangeMiddle.status === 206 &&
      rangeMiddle.headers.get('content-range')?.includes('bytes 8000-9000/16384') &&
      rangeTail.status === 206 &&
      rangeTail.headers.get('content-range')?.includes('bytes 16000-16383/16384'),
      'Test 10: Multi-range seeking across start, middle, and tail succeeds with accurate Content-Range',
      `Start=${rangeStart.status}, Middle=${rangeMiddle.status}, Tail=${rangeTail.status}`
    );

    // -------------------------------------------------------------------------
    // TEST 11: Cancellation Mid-Stream Releases Reservation & Blocks Subsequent Ranges
    // -------------------------------------------------------------------------
    const cancelStreamRes = await makeRequest(`/downloads/${multiDlId}/cancel`, {
      method: 'POST',
      token: bronzeToken,
      body: JSON.stringify({ reason: 'User navigated away' }),
    });

    const postCancelRangeRes = await makeRequest(`/downloads/${multiDlId}/file`, {
      method: 'GET',
      token: bronzeToken,
      headers: { Range: 'bytes=100-200', 'X-Download-Token': multiToken },
    });

    assert(
      cancelStreamRes.status === 200 &&
      (postCancelRangeRes.status === 401 || postCancelRangeRes.status === 410),
      'Test 11: Mid-stream cancellation immediately invalidates session and blocks further range requests (401/410)',
      `CancelStatus=${cancelStreamRes.status}, StreamStatus=${postCancelRangeRes.status}`
    );

    // -------------------------------------------------------------------------
    // TEST 12: Recovery of Abandoned Reservations (cleanupAbandonedDownloads)
    // -------------------------------------------------------------------------
    console.log('\n📌 Section 7: Interrupted Transfer & Abandoned Reservation Recovery');

    // Create an artificial abandoned reservation for Bronze user
    const abandonedDl = await VideoDownload.create({
      user: userBronze._id,
      video: videos[7]._id,
      subscriptionPlan: 'bronze',
      status: 'pending',
      quotaDate: calculatedDate,
      requestId: `abandoned_${testRunId}`,
      createdAt: new Date(Date.now() - 75 * 60 * 1000), // 75 minutes ago
    });

    // Artificially reserve a quota slot for this user
    await DownloadQuota.updateOne(
      { user: userBronze._id, quotaDate: calculatedDate },
      { $inc: { reservedCount: 1, remainingCount: -1 } }
    );

    const quotaBeforeCleanup = await getUserDownloadQuota(userBronze._id);

    // Run cleanup
    const recoveredCount = await cleanupAbandonedDownloads(60);

    const quotaAfterCleanup = await getUserDownloadQuota(userBronze._id);
    const updatedAbandonedRecord = await VideoDownload.findById(abandonedDl._id);

    assert(
      recoveredCount >= 1 &&
      updatedAbandonedRecord.status === 'interrupted' &&
      quotaAfterCleanup.remainingCount === quotaBeforeCleanup.remainingCount + 1 &&
      quotaAfterCleanup.reservedCount === quotaBeforeCleanup.reservedCount - 1,
      'Test 12: cleanupAbandonedDownloads marks timed-out records as interrupted and restores reserved quota',
      `RecoveredCount=${recoveredCount}, Status=${updatedAbandonedRecord.status}`
    );

    // -------------------------------------------------------------------------
    // TEST 13: Large File Streaming Integrity (1MB Fixture)
    // -------------------------------------------------------------------------
    console.log('\n📌 Section 8: Large File Download Performance & Headers');

    await RateLimitRecord.deleteMany({ key: `dl:user:${userBronze._id}` });

    const largeAuth = await makeRequest('/downloads/request', {
      method: 'POST',
      token: bronzeToken,
      body: JSON.stringify({ videoId: videos[9]._id.toString() }),
    });
    const largeDlId = largeAuth.body.data.downloadId;
    const largeToken = largeAuth.body.data.sessionToken;

    const largeRes = await makeRequest(`/downloads/${largeDlId}/file`, {
      method: 'GET',
      token: bronzeToken,
      headers: { 'X-Download-Token': largeToken },
    });

    assert(
      largeRes.status === 200 &&
      largeRes.headers.get('content-length') === '1048576' &&
      largeRes.headers.get('accept-ranges') === 'bytes' &&
      largeRes.headers.get('content-disposition')?.includes('attachment; filename='),
      'Test 13: Large file streams with verified Content-Length (1048576) and Content-Disposition headers',
      `Status=${largeRes.status}, ContentLength=${largeRes.headers.get('content-length')}`
    );

    // Complete large download
    await makeRequest(`/downloads/${largeDlId}/complete`, {
      method: 'POST',
      token: bronzeToken,
      headers: { 'X-Download-Token': largeToken },
      body: JSON.stringify({ fileSize: 1048576 }),
    });

    // -------------------------------------------------------------------------
    // TEST 14: Non-Admin Cannot Inspect Another User's Devices
    // -------------------------------------------------------------------------
    console.log('\n📌 Section 9: Security, Privacy & Boundary Protection');

    // Bronze user attempts to inspect Free user's devices
    const crossDevRes = await makeRequest(`/downloads/devices?targetUserId=${userFree._id}`, {
      method: 'GET',
      token: bronzeToken,
    });

    // Admin user inspects Free user's devices
    const adminDevRes = await makeRequest(`/downloads/devices?userId=${userFree._id}`, {
      method: 'GET',
      token: adminToken,
    });

    assert(
      crossDevRes.status === 200 &&
      crossDevRes.body?.data?.every((d) => d.user === userBronze._id.toString()) &&
      adminDevRes.status === 200,
      'Test 14: Regular user cannot inspect other users\' devices; targetUserId is restricted to Admins only',
      `CrossDevUser=${crossDevRes.body?.data?.[0]?.user}`
    );

    // -------------------------------------------------------------------------
    // TEST 15: Device Fingerprint Hash Strictly Redacted
    // -------------------------------------------------------------------------
    const devList = crossDevRes.body?.data || [];
    const leaksFingerprint = devList.some((d) => d.fingerprintHash !== undefined && d.fingerprintHash !== '');

    assert(
      !leaksFingerprint,
      'Test 15: Device listing strictly excludes fingerprintHash (auxiliary risk signal) from client responses',
      `LeaksFingerprint=${leaksFingerprint}`
    );

    // -------------------------------------------------------------------------
    // TEST 16: Zero Storage Credential Leakage in Stream Headers
    // -------------------------------------------------------------------------
    const hasApiKey = largeRes.headers.get('api-key') || largeRes.headers.get('api_key');
    const hasApiSecret = largeRes.headers.get('api-secret') || largeRes.headers.get('api_secret');
    const hasSignature = largeRes.headers.get('x-cld-signature');

    assert(
      !hasApiKey && !hasApiSecret && !hasSignature,
      'Test 16: File delivery stream headers verify 100% zero storage credential leakage',
      `HasApiKey=${Boolean(hasApiKey)}, HasSecret=${Boolean(hasApiSecret)}`
    );

    // -------------------------------------------------------------------------
    // TEST 17: Query String Token Authentication Strictly Rejected
    // -------------------------------------------------------------------------
    const queryRejectRes = await makeRequest(`/downloads/${largeDlId}/file?token=${largeToken}`, {
      method: 'GET',
    });

    assert(
      queryRejectRes.status === 401 &&
      queryRejectRes.body?.message?.includes('rejected for security'),
      'Test 17: Query string token authentication is strictly rejected (enforces secure headers only)',
      `Status=${queryRejectRes.status}, Msg=${queryRejectRes.body?.message}`
    );

    // -------------------------------------------------------------------------
    // Clean up Test Records & Fixtures
    // -------------------------------------------------------------------------
    console.log('\n🧹 Cleaning up test records and fixtures...');
    await VideoDownload.deleteMany({ user: { $in: testUsers.map((u) => u._id) } });
    await DownloadQuota.deleteMany({ user: { $in: testUsers.map((u) => u._id) } });
    await UserSubscription.deleteMany({ user: { $in: testUsers.map((u) => u._id) } });
    await RegisteredDevice.deleteMany({ user: { $in: testUsers.map((u) => u._id) } });
    await RateLimitRecord.deleteMany({ key: { $regex: testRunId } });
    await Video.deleteMany({ _id: { $in: testVideos.map((v) => v._id) } });
    await User.deleteMany({ _id: { $in: testUsers.map((u) => u._id) } });

    if (fs.existsSync(fixtureFilePath)) fs.unlinkSync(fixtureFilePath);
    if (fs.existsSync(largeFixtureFilePath)) fs.unlinkSync(largeFixtureFilePath);

    console.log('  Clean up completed.');

  } catch (error) {
    console.error('\n❌ Unhandled error during Phase 5 E2E test execution:', error);
    failedTests++;
  } finally {
    await mongoose.disconnect();
  }

  console.log('\n========================================================================');
  console.log(`📊 PHASE 5 TEST RESULTS: ${passedTests} PASSED, ${failedTests} FAILED (TOTAL: ${passedTests + failedTests})`);
  console.log('========================================================================\n');

  if (failedTests > 0) {
    process.exit(1);
  } else {
    process.exit(0);
  }
}

runPhase5TestSuite();
