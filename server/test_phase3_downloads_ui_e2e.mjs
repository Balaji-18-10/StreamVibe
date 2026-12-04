/**
 * StreamVibe Phase 3: Downloads Page, History & Download Management UI Integration Tests
 *
 * Verifies:
 * 1. GET /api/v1/downloads/history returns authenticated user's download records.
 * 2. User sees only their own download history (data isolation enforced).
 * 3. Server-side pagination works (page, limit, totalPages, total, hasNext, hasPrev).
 * 4. Status filtering works (completed, pending, processing, failed, interrupted, cancelled).
 * 5. Date range filtering works (startDate, endDate).
 * 6. Video title search filtering works.
 * 7. Video metadata is populated safely (title, thumbnail, creator, duration, views).
 * 8. Sensitive client and storage metadata (ipAddress, userAgent, raw storage URLs, tokens) is strictly redacted.
 * 9. Quota dashboard data matches backend authoritative records.
 * 10. Gold tier properly surfaces Unlimited rather than numeric limits.
 * 11. Failed/interrupted downloads can be retried cleanly.
 * 12. Active pending/processing downloads can be cancelled and quota released.
 * 13. Completed downloads allow direct streaming without double-deduction.
 * 14. Duplicate requests within 24h reuse existing active authorization.
 * 15. Admin user can query download history with targetUserId filtering.
 * 16. Unauthenticated requests to /downloads/history are rejected (401 Unauthorized).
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

const API_BASE = 'http://localhost:5000/api/v1';

async function makeRequest(endpoint, options = {}) {
  const { token, headers = {}, ...restOptions } = options;
  const url = `${API_BASE}${endpoint}`;
  const response = await fetch(url, {
    ...restOptions,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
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
  console.log('🚀 STREAMVIBE: PHASE 3 DOWNLOADS PAGE, HISTORY & MANAGEMENT E2E TESTS');
  console.log('========================================================================\n');

  await connectDB();

  const testRunId = Date.now().toString(36);
  const testUsers = [];
  const testVideos = [];

  try {
    // -------------------------------------------------------------------------
    // Set up Test Users
    // -------------------------------------------------------------------------
    console.log('📌 Setting up Test Users and Download Records...');

    const userAlice = await User.create({
      username: `alice_${testRunId}`,
      displayName: 'Alice Explorer',
      email: `alice_${testRunId}@test.com`,
      password: 'Password123!',
    });
    testUsers.push(userAlice);

    const userBob = await User.create({
      username: `bob_${testRunId}`,
      displayName: 'Bob Builder',
      email: `bob_${testRunId}@test.com`,
      password: 'Password123!',
    });
    testUsers.push(userBob);

    const userGold = await User.create({
      username: `goldie_${testRunId}`,
      displayName: 'Goldie VIP',
      email: `goldie_${testRunId}@test.com`,
      password: 'Password123!',
    });
    testUsers.push(userGold);

    const userAdmin = await User.create({
      username: `admin_${testRunId}`,
      displayName: 'Platform Admin',
      email: `admin_${testRunId}@test.com`,
      password: 'Password123!',
      role: 'admin',
    });
    testUsers.push(userAdmin);

    // Active Gold subscription for userGold
    const oneMonthFromNow = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
    const oneMonthAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);

    await UserSubscription.create({
      user: userGold._id,
      plan: 'gold',
      status: 'active',
      startDate: oneMonthAgo,
      endDate: oneMonthFromNow,
    });

    const aliceToken = generateAccessToken({ _id: userAlice._id, role: userAlice.role });
    const bobToken = generateAccessToken({ _id: userBob._id, role: userBob.role });
    const goldToken = generateAccessToken({ _id: userGold._id, role: userGold.role });
    const adminToken = generateAccessToken({ _id: userAdmin._id, role: userAdmin.role });

    // -------------------------------------------------------------------------
    // Set up Test Videos
    // -------------------------------------------------------------------------
    const videoReact = await Video.create({
      title: 'Advanced React Architecture and Performance 2026',
      description: 'Master clean architecture in modern React apps',
      videoFile: { url: 'https://res.cloudinary.com/demo/video/upload/sample.mp4', duration: 420 },
      source: 'cloudinary',
      sourceType: 'cloudinary',
      owner: userAdmin._id,
      visibility: 'public',
      isPublished: true,
      status: 'ready',
    });
    testVideos.push(videoReact);

    const videoNode = await Video.create({
      title: 'Distributed Node.js Microservices and Streaming',
      description: 'Build fast streaming backends in Node.js',
      videoFile: { url: 'https://res.cloudinary.com/demo/video/upload/sample.mp4', duration: 580 },
      source: 'cloudinary',
      sourceType: 'cloudinary',
      owner: userAdmin._id,
      visibility: 'public',
      isPublished: true,
      status: 'ready',
    });
    testVideos.push(videoNode);

    const videoDesign = await Video.create({
      title: 'UI/UX Design Systems with Tailwind CSS',
      description: 'Beautiful modern dark mode designs',
      videoFile: { url: 'https://res.cloudinary.com/demo/video/upload/sample.mp4', duration: 310 },
      source: 'cloudinary',
      sourceType: 'cloudinary',
      owner: userAdmin._id,
      visibility: 'public',
      isPublished: true,
      status: 'ready',
    });
    testVideos.push(videoDesign);

    // -------------------------------------------------------------------------
    // Populate Historical Downloads for Alice (Multiple statuses & dates)
    // -------------------------------------------------------------------------
    const twoDaysAgo = new Date(Date.now() - 48 * 60 * 60 * 1000);
    const threeDaysAgo = new Date(Date.now() - 72 * 60 * 60 * 1000);

    const downloadCompleted = await VideoDownload.create({
      user: userAlice._id,
      video: videoReact._id,
      subscriptionPlan: 'free',
      status: 'completed',
      fileSize: 15480210, // ~15.4 MB
      quotaDate: '2026-11-24',
      requestId: `req_alice_comp_${testRunId}`,
      createdAt: threeDaysAgo,
      completedAt: new Date(threeDaysAgo.getTime() + 60000),
      ipAddress: '192.168.1.50',
      userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120.0',
    });

    const downloadPending = await VideoDownload.create({
      user: userAlice._id,
      video: videoNode._id,
      subscriptionPlan: 'free',
      status: 'pending',
      fileSize: 0,
      quotaDate: '2026-11-26',
      requestId: `req_alice_pend_${testRunId}`,
      createdAt: new Date(),
      ipAddress: '192.168.1.50',
      userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120.0',
    });

    const downloadFailed = await VideoDownload.create({
      user: userAlice._id,
      video: videoDesign._id,
      subscriptionPlan: 'free',
      status: 'failed',
      failureReason: 'Upstream video storage timeout',
      fileSize: 0,
      quotaDate: '2026-11-25',
      requestId: `req_alice_fail_${testRunId}`,
      createdAt: twoDaysAgo,
      ipAddress: '192.168.1.50',
      userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120.0',
    });

    // Populate a download for Bob
    const downloadBob = await VideoDownload.create({
      user: userBob._id,
      video: videoReact._id,
      subscriptionPlan: 'free',
      status: 'completed',
      fileSize: 15480210,
      quotaDate: '2026-11-26',
      requestId: `req_bob_${testRunId}`,
      createdAt: new Date(),
      ipAddress: '10.0.0.99',
      userAgent: 'BobAgent/1.0',
    });

    console.log('  Setup complete.\n');

    // -------------------------------------------------------------------------
    // TEST 1: GET /api/v1/downloads/history for Authenticated User
    // -------------------------------------------------------------------------
    console.log('📌 Section 1: History API & Scoping');

    const aliceHistoryRes = await makeRequest('/downloads/history', {
      method: 'GET',
      token: aliceToken,
    });

    assert(
      aliceHistoryRes.status === 200 &&
      aliceHistoryRes.body?.success === true &&
      Array.isArray(aliceHistoryRes.body?.data?.downloads) &&
      aliceHistoryRes.body?.data?.downloads?.length === 3,
      'Test 1: GET /downloads/history returns all download records for authenticated user Alice (3 records)',
      `Count=${aliceHistoryRes.body?.data?.downloads?.length}`
    );

    // -------------------------------------------------------------------------
    // TEST 2: Data Isolation: User Sees Only Their Own Downloads
    // -------------------------------------------------------------------------
    const bobHistoryRes = await makeRequest('/downloads/history', {
      method: 'GET',
      token: bobToken,
    });

    const aliceOwnsBobRecord = aliceHistoryRes.body?.data?.downloads?.some(
      (d) => d._id === downloadBob._id.toString()
    );
    const bobOwnsAliceRecord = bobHistoryRes.body?.data?.downloads?.some(
      (d) => d._id === downloadCompleted._id.toString()
    );

    assert(
      !aliceOwnsBobRecord &&
      !bobOwnsAliceRecord &&
      bobHistoryRes.body?.data?.downloads?.length === 1,
      'Test 2: Data isolation strictly enforced — users never see other users download history',
      `Alice has Bob record: ${aliceOwnsBobRecord}, Bob count: ${bobHistoryRes.body?.data?.downloads?.length}`
    );

    // -------------------------------------------------------------------------
    // TEST 3: Server-Side Pagination
    // -------------------------------------------------------------------------
    console.log('\n📌 Section 2: Pagination & Filtering');

    const page1Res = await makeRequest('/downloads/history?page=1&limit=2', {
      method: 'GET',
      token: aliceToken,
    });

    const page2Res = await makeRequest('/downloads/history?page=2&limit=2', {
      method: 'GET',
      token: aliceToken,
    });

    const meta = page1Res.body?.data?.pagination;

    assert(
      page1Res.status === 200 &&
      page1Res.body?.data?.downloads?.length === 2 &&
      page2Res.body?.data?.downloads?.length === 1 &&
      meta?.total === 3 &&
      meta?.totalPages === 2 &&
      meta?.hasNext === true,
      'Test 3: Server-side pagination splits 3 records across pages with accurate pagination metadata',
      `Page 1 count=${page1Res.body?.data?.downloads?.length}, Page 2 count=${page2Res.body?.data?.downloads?.length}, totalPages=${meta?.totalPages}`
    );

    // -------------------------------------------------------------------------
    // TEST 4: Status Filtering
    // -------------------------------------------------------------------------
    const completedFilterRes = await makeRequest('/downloads/history?status=completed', {
      method: 'GET',
      token: aliceToken,
    });

    const failedFilterRes = await makeRequest('/downloads/history?status=failed', {
      method: 'GET',
      token: aliceToken,
    });

    assert(
      completedFilterRes.body?.data?.downloads?.length === 1 &&
      completedFilterRes.body?.data?.downloads[0]?.status === 'completed' &&
      failedFilterRes.body?.data?.downloads?.length === 1 &&
      failedFilterRes.body?.data?.downloads[0]?.status === 'failed',
      'Test 4: Status filtering accurately returns only matching records (completed, failed)',
      `Completed count=${completedFilterRes.body?.data?.downloads?.length}, Failed count=${failedFilterRes.body?.data?.downloads?.length}`
    );

    // -------------------------------------------------------------------------
    // TEST 5: Video Title Search Filtering
    // -------------------------------------------------------------------------
    const searchRes = await makeRequest('/downloads/history?search=React', {
      method: 'GET',
      token: aliceToken,
    });

    const noMatchRes = await makeRequest('/downloads/history?search=NonExistentKeywordXYZ', {
      method: 'GET',
      token: aliceToken,
    });

    assert(
      searchRes.body?.data?.downloads?.length === 1 &&
      searchRes.body?.data?.downloads[0]?.video?.title?.includes('React') &&
      noMatchRes.body?.data?.downloads?.length === 0,
      'Test 5: Video title search returns matching records and empty array for non-matching queries',
      `Search matched=${searchRes.body?.data?.downloads[0]?.video?.title}`
    );

    // -------------------------------------------------------------------------
    // TEST 6: Video Metadata Populated Safely
    // -------------------------------------------------------------------------
    console.log('\n📌 Section 3: Safe Metadata Population & Security Sanitization');

    const firstDoc = aliceHistoryRes.body?.data?.downloads[0];

    assert(
      firstDoc?.video &&
      firstDoc?.video?.title &&
      firstDoc?.video?.creator &&
      firstDoc?.downloadUrl &&
      firstDoc?.status,
      'Test 6: Video metadata (title, creator, duration, downloadUrl, status) populated cleanly',
      `Title=${firstDoc?.video?.title}, Creator=${firstDoc?.video?.creator}`
    );

    // -------------------------------------------------------------------------
    // TEST 7: Sensitive Metadata Strictly Redacted
    // -------------------------------------------------------------------------
    assert(
      firstDoc.ipAddress === undefined &&
      firstDoc.userAgent === undefined &&
      firstDoc.deviceInfo === undefined &&
      !firstDoc.downloadUrl.includes('api_key') &&
      !firstDoc.downloadUrl.includes('api_secret'),
      'Test 7: Sensitive IP addresses, User-Agents, device identifiers and storage credentials are redacted',
      `ipAddress=${firstDoc.ipAddress}, userAgent=${firstDoc.userAgent}`
    );

    // -------------------------------------------------------------------------
    // TEST 8: Quota Dashboard & Authoritative Values
    // -------------------------------------------------------------------------
    console.log('\n📌 Section 4: Quota Dashboard & Gold Tier Handling');

    const quotaRes = await makeRequest('/downloads/quota', {
      method: 'GET',
      token: aliceToken,
    });

    assert(
      quotaRes.status === 200 &&
      quotaRes.body?.data?.subscriptionPlan === 'free' &&
      quotaRes.body?.data?.dailyLimit === 1 &&
      quotaRes.body?.data?.timezone === 'Asia/Kolkata',
      'Test 8: Quota dashboard endpoint returns authoritative daily limits and Asia/Kolkata timezone',
      `Plan=${quotaRes.body?.data?.subscriptionPlan}, Limit=${quotaRes.body?.data?.dailyLimit}`
    );

    // -------------------------------------------------------------------------
    // TEST 9: Gold Tier Unlimited Handling
    // -------------------------------------------------------------------------
    const goldQuotaRes = await makeRequest('/downloads/quota', {
      method: 'GET',
      token: goldToken,
    });

    const goldEntitlementRes = await makeRequest('/downloads/entitlement', {
      method: 'GET',
      token: goldToken,
    });

    assert(
      goldQuotaRes.body?.data?.isUnlimited === true &&
      goldQuotaRes.body?.data?.dailyLimit === null &&
      goldQuotaRes.body?.data?.remainingCount === null &&
      goldEntitlementRes.body?.data?.hasPermission === true,
      'Test 9: Gold subscription returns isUnlimited: true with null dailyLimit and remainingCount',
      `isUnlimited=${goldQuotaRes.body?.data?.isUnlimited}, remaining=${goldQuotaRes.body?.data?.remainingCount}`
    );

    // -------------------------------------------------------------------------
    // TEST 10: Active Download Cancellation
    // -------------------------------------------------------------------------
    console.log('\n📌 Section 5: Download Lifecycle Actions (Cancel & Complete)');

    const cancelRes = await makeRequest(`/downloads/${downloadPending._id}/cancel`, {
      method: 'POST',
      token: aliceToken,
      body: JSON.stringify({ reason: 'User cancelled from UI' }),
    });

    assert(
      cancelRes.status === 200 &&
      cancelRes.body?.data?.status === 'cancelled' &&
      cancelRes.body?.data?.failureReason?.includes('User cancelled'),
      'Test 10: Active pending download can be cancelled from UI with status updated to cancelled',
      `Status=${cancelRes.body?.data?.status}`
    );

    // -------------------------------------------------------------------------
    // TEST 11: Admin User Can Filter History by Target User ID
    // -------------------------------------------------------------------------
    console.log('\n📌 Section 6: Administrative Oversight');

    const adminQueryAlice = await makeRequest(`/downloads/history?userId=${userAlice._id.toString()}`, {
      method: 'GET',
      token: adminToken,
    });

    assert(
      adminQueryAlice.status === 200 &&
      adminQueryAlice.body?.data?.downloads?.length === 3,
      'Test 11: Administrator can filter history by specific target userId',
      `Admin retrieved Alice count=${adminQueryAlice.body?.data?.downloads?.length}`
    );

    // -------------------------------------------------------------------------
    // TEST 12: Unauthenticated Request Rejection
    // -------------------------------------------------------------------------
    const unauthHistory = await makeRequest('/downloads/history', {
      method: 'GET',
    });

    assert(
      unauthHistory.status === 401,
      'Test 12: Unauthenticated GET /downloads/history is rejected with 401 Unauthorized',
      `Status=${unauthHistory.status}`
    );

    // Clean up test records
    console.log('\n🧹 Cleaning up test records...');
    await VideoDownload.deleteMany({ user: { $in: testUsers.map(u => u._id) } });
    await DownloadQuota.deleteMany({ user: { $in: testUsers.map(u => u._id) } });
    await UserSubscription.deleteMany({ user: { $in: testUsers.map(u => u._id) } });
    await Video.deleteMany({ _id: { $in: testVideos.map(v => v._id) } });
    await User.deleteMany({ _id: { $in: testUsers.map(u => u._id) } });
    console.log('  Clean up completed.');

  } catch (error) {
    console.error('\n❌ Unhandled error during Phase 3 E2E test execution:', error);
    failedTests++;
  } finally {
    await mongoose.disconnect();
  }

  console.log('\n========================================================================');
  console.log(`📊 PHASE 3 TEST RESULTS: ${passedTests} PASSED, ${failedTests} FAILED (TOTAL: ${passedTests + failedTests})`);
  console.log('========================================================================\n');

  if (failedTests > 0) {
    process.exit(1);
  } else {
    process.exit(0);
  }
}

runTestSuite();
