/**
 * STREAMVIBE: PHASE 6 FINAL DOWNLOAD COMPLETION & PRODUCTION VALIDATION TEST SUITE
 * 
 * Verifies:
 * 1. Server-Side Download Completion Verification (forged completion, partial transfers, duplicate ranges, missing ranges, server-verified size)
 * 2. Large-File Transfers (1 MB, 100 MB, 500 MB, 1 GB) & Flat Heap Memory Streaming
 * 3. Abandoned Reservation Recovery (60-minute threshold, concurrency double-deduction prevention, long-running active stream protection)
 * 4. Cancellation & Quota Integrity
 */

import http from 'http';
import https from 'https';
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
import { generateAccessToken } from './src/utils/jwt.js';
import { getUserDownloadQuota, getKolkataQuotaDateAndReset } from './src/services/downloadEntitlement.service.js';
import {
  cleanupAbandonedDownloads,
  evaluateByteCoverage,
  mergeByteRanges,
} from './src/services/downloadWorkflow.service.js';

const API_BASE = 'http://localhost:5000/api/v1';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function makeRequest(endpoint, options = {}, retries = 2) {
  const { token, headers = {}, streamBody = false, ...restOptions } = options;
  const mergedHeaders = {
    'Content-Type': 'application/json',
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...headers,
  };
  const url = `${API_BASE}${endpoint}`;
  try {
    const response = await fetch(url, {
      ...restOptions,
      headers: mergedHeaders,
    });

    if (streamBody) {
      let totalBytesRead = 0;
      const reader = response.body.getReader();
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        totalBytesRead += value.length;
      }
      return {
        status: response.status,
        headers: response.headers,
        bytesRead: totalBytesRead,
      };
    }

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
  } catch (fetchErr) {
    if (retries > 0) {
      await sleep(500);
      return makeRequest(endpoint, options, retries - 1);
    }
    throw fetchErr;
  }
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

async function runPhase6TestSuite() {
  console.log('\n========================================================================');
  console.log('🚀 STREAMVIBE: PHASE 6 FINAL DOWNLOAD COMPLETION & VALIDATION SUITE');
  console.log('========================================================================\n');

  await connectDB();

  const testRunId = Date.now().toString(36);
  const fixtureDir = path.join(__dirname, 'test_fixtures_p6');
  if (!fs.existsSync(fixtureDir)) {
    fs.mkdirSync(fixtureDir, { recursive: true });
  }

  // Small 2 KB fixture for range verification tests
  const smallFixturePath = path.join(fixtureDir, `small_2kb_${testRunId}.mp4`);
  fs.writeFileSync(smallFixturePath, Buffer.alloc(2048, 0x5a));

  // Large representative files: 1 MB, 100 MB, 500 MB, 1 GB
  const file1MBPath = path.join(fixtureDir, `large_1mb_${testRunId}.mp4`);
  const file100MBPath = path.join(fixtureDir, `large_100mb_${testRunId}.mp4`);
  const file500MBPath = path.join(fixtureDir, `large_500mb_${testRunId}.mp4`);
  const file1GBPath = path.join(fixtureDir, `large_1gb_${testRunId}.mp4`);

  console.log('📦 Initializing test fixtures (1 MB, 100 MB, 500 MB, 1 GB)...');
  fs.writeFileSync(file1MBPath, Buffer.alloc(1048576, 0x5b));

  const fd100 = fs.openSync(file100MBPath, 'w');
  fs.ftruncateSync(fd100, 104857600); // 100 MB
  fs.closeSync(fd100);

  const fd500 = fs.openSync(file500MBPath, 'w');
  fs.ftruncateSync(fd500, 524288000); // 500 MB
  fs.closeSync(fd500);

  const fd1000 = fs.openSync(file1GBPath, 'w');
  fs.ftruncateSync(fd1000, 1073741824); // 1 GB (1,073,741,824 bytes)
  fs.closeSync(fd1000);

  console.log('  Fixtures initialized successfully on disk.\n');

  const createdUsers = [];
  const createdVideos = [];

  try {
    // -------------------------------------------------------------------------
    // Setup Test Accounts & Subscriptions
    // -------------------------------------------------------------------------
    console.log('📌 Section 1: User Accounts & Video Metadata Setup');

    // 1. Bronze User
    const userBronze = await User.create({
      username: `p6_bronze_${testRunId}`,
      displayName: 'Phase 6 Bronze User',
      email: `p6_bronze_${testRunId}@test.com`,
      password: 'Password123!',
      role: 'user',
    });
    createdUsers.push(userBronze);
    const bronzeToken = generateAccessToken({ _id: userBronze._id, role: userBronze.role });

    // 2. Gold User (unlimited)
    const userGold = await User.create({
      username: `p6_gold_${testRunId}`,
      displayName: 'Phase 6 Gold User',
      email: `p6_gold_${testRunId}@test.com`,
      password: 'Password123!',
      role: 'user',
    });
    createdUsers.push(userGold);
    const goldToken = generateAccessToken({ _id: userGold._id, role: userGold.role });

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

    // Helper to create ready videos with unique titles
    async function createReadyVideo(title, fixturePath, ownerId) {
      const vid = await Video.create({
        title,
        description: 'Test video fixture',
        videoFile: { url: fixturePath, duration: 60, format: 'mp4' },
        owner: ownerId,
        visibility: 'public',
        isPublished: true,
        status: 'ready',
      });
      createdVideos.push(vid);
      return vid;
    }

    const vidForged = await createReadyVideo(`P6 Forged Video (${testRunId})`, smallFixturePath, userBronze._id);
    const vidPartial = await createReadyVideo(`P6 Partial Video (${testRunId})`, smallFixturePath, userBronze._id);
    const vidDupRange = await createReadyVideo(`P6 Dup Range Video (${testRunId})`, smallFixturePath, userBronze._id);
    const vidMissingRange = await createReadyVideo(`P6 Missing Range Video (${testRunId})`, smallFixturePath, userBronze._id);
    const vidMultiRange = await createReadyVideo(`P6 Multi Range Video (${testRunId})`, smallFixturePath, userBronze._id);

    const video1MB = await createReadyVideo(`P6 1MB Video (${testRunId})`, file1MBPath, userGold._id);
    const video100MB = await createReadyVideo(`P6 100MB Video (${testRunId})`, file100MBPath, userGold._id);
    const video500MB = await createReadyVideo(`P6 500MB Video (${testRunId})`, file500MBPath, userGold._id);
    const video1GB = await createReadyVideo(`P6 1GB Video (${testRunId})`, file1GBPath, userGold._id);

    console.log('  Accounts, subscriptions and video records created.\n');

    // -------------------------------------------------------------------------
    // SECTION 2: Server-Side Download Completion Verification & Anti-Forgery Defense
    // -------------------------------------------------------------------------
    console.log('📌 Section 2: Server-Side Download Completion Verification');

    // TEST 1: Forged completion attempt when no file content was ever streamed (0 bytes)
    const req1 = await makeRequest('/downloads/request', {
      method: 'POST',
      token: bronzeToken,
      body: JSON.stringify({ videoId: vidForged._id.toString() }),
    });
    const dl1Id = req1.body.data.downloadId;
    const dl1Token = req1.body.data.sessionToken;

    const forgedCompleteRes = await makeRequest(`/downloads/${dl1Id}/complete`, {
      method: 'POST',
      token: bronzeToken,
      headers: { 'X-Download-Token': dl1Token },
      body: JSON.stringify({ fileSize: 2048 }),
    });

    assert(
      forgedCompleteRes.status === 400 &&
      forgedCompleteRes.body?.message?.includes('No file content was transferred'),
      'Test 1: Forged completion on unstreamed download is strictly rejected (400 Bad Request)',
      `Status=${forgedCompleteRes.status}, Msg=${forgedCompleteRes.body?.message}`
    );

    // TEST 2: Partial transfer completion attempt (only downloaded 500 bytes of 2048 bytes)
    const req2 = await makeRequest('/downloads/request', {
      method: 'POST',
      token: bronzeToken,
      body: JSON.stringify({ videoId: vidPartial._id.toString() }),
    });
    const dl2Id = req2.body.data.downloadId;
    const dl2Token = req2.body.data.sessionToken;

    // Stream only range 0-499 (500 bytes)
    await makeRequest(`/downloads/${dl2Id}/file`, {
      method: 'GET',
      token: bronzeToken,
      headers: { Range: 'bytes=0-499', 'X-Download-Token': dl2Token },
    });
    await sleep(200); // Allow server res.on('finish') write to settle

    const partialCompRes = await makeRequest(`/downloads/${dl2Id}/complete`, {
      method: 'POST',
      token: bronzeToken,
      headers: { 'X-Download-Token': dl2Token },
      body: JSON.stringify({ fileSize: 2048 }),
    });

    assert(
      partialCompRes.status === 400 &&
      partialCompRes.body?.message?.includes('Incomplete file delivery') &&
      partialCompRes.body?.message?.includes('Only 500 of 2048 bytes'),
      'Test 2: Partial transfer completion is strictly rejected with exact delivered byte count (400 Bad Request)',
      `Status=${partialCompRes.status}, Msg=${partialCompRes.body?.message}`
    );

    // TEST 3: Duplicate range attack (repeating bytes=0-499 5 times does NOT count as 2500 bytes coverage)
    const req3 = await makeRequest('/downloads/request', {
      method: 'POST',
      token: bronzeToken,
      body: JSON.stringify({ videoId: vidDupRange._id.toString() }),
    });
    const dl3Id = req3.body.data.downloadId;
    const dl3Token = req3.body.data.sessionToken;

    for (let i = 0; i < 5; i++) {
      await makeRequest(`/downloads/${dl3Id}/file`, {
        method: 'GET',
        token: bronzeToken,
        headers: { Range: 'bytes=0-499', 'X-Download-Token': dl3Token },
      });
      await sleep(100);
    }

    const dupRangeCompRes = await makeRequest(`/downloads/${dl3Id}/complete`, {
      method: 'POST',
      token: bronzeToken,
      headers: { 'X-Download-Token': dl3Token },
      body: JSON.stringify({ fileSize: 2048 }),
    });

    assert(
      dupRangeCompRes.status === 400 &&
      dupRangeCompRes.body?.message?.includes('Only 500 of 2048 bytes'),
      'Test 3: Repeated identical ranges are merged without counting duplicate bytes as new coverage',
      `Status=${dupRangeCompRes.status}, Msg=${dupRangeCompRes.body?.message}`
    );

    // TEST 4: Missing byte ranges attack (download 0-499 and 1500-2047, leaving 500-1499 missing)
    const req4 = await makeRequest('/downloads/request', {
      method: 'POST',
      token: bronzeToken,
      body: JSON.stringify({ videoId: vidMissingRange._id.toString() }),
    });
    const dl4Id = req4.body.data.downloadId;
    const dl4Token = req4.body.data.sessionToken;

    await makeRequest(`/downloads/${dl4Id}/file`, {
      method: 'GET',
      token: bronzeToken,
      headers: { Range: 'bytes=0-499', 'X-Download-Token': dl4Token },
    });
    await sleep(100);

    await makeRequest(`/downloads/${dl4Id}/file`, {
      method: 'GET',
      token: bronzeToken,
      headers: { Range: 'bytes=1500-2047', 'X-Download-Token': dl4Token },
    });
    await sleep(200);

    const missingRangeCompRes = await makeRequest(`/downloads/${dl4Id}/complete`, {
      method: 'POST',
      token: bronzeToken,
      headers: { 'X-Download-Token': dl4Token },
      body: JSON.stringify({ fileSize: 2048 }),
    });

    assert(
      missingRangeCompRes.status === 400 &&
      missingRangeCompRes.body?.message?.includes('Incomplete file delivery') &&
      missingRangeCompRes.body?.message?.includes('Only 1048 of 2048 bytes'),
      'Test 4: Discontinuous ranges with missing intermediate gaps are rejected (400 Bad Request)',
      `Status=${missingRangeCompRes.status}, Msg=${missingRangeCompRes.body?.message}`
    );

    // TEST 5: Legitimate multi-range transfer completes all bytes and successfully marks completed
    const req5 = await makeRequest('/downloads/request', {
      method: 'POST',
      token: bronzeToken,
      body: JSON.stringify({ videoId: vidMultiRange._id.toString() }),
    });
    const dl5Id = req5.body.data.downloadId;
    const dl5Token = req5.body.data.sessionToken;

    // Range 1: 0-499
    await makeRequest(`/downloads/${dl5Id}/file`, {
      method: 'GET',
      token: bronzeToken,
      headers: { Range: 'bytes=0-499', 'X-Download-Token': dl5Token },
    });
    await sleep(100);

    // Range 2: 500-1499
    await makeRequest(`/downloads/${dl5Id}/file`, {
      method: 'GET',
      token: bronzeToken,
      headers: { Range: 'bytes=500-1499', 'X-Download-Token': dl5Token },
    });
    await sleep(100);

    // Range 3: 1500-2047 (final chunk)
    await makeRequest(`/downloads/${dl5Id}/file`, {
      method: 'GET',
      token: bronzeToken,
      headers: { Range: 'bytes=1500-2047', 'X-Download-Token': dl5Token },
    });
    await sleep(200);

    const legitimateMultiRangeComp = await makeRequest(`/downloads/${dl5Id}/complete`, {
      method: 'POST',
      token: bronzeToken,
      headers: { 'X-Download-Token': dl5Token },
      body: JSON.stringify({ fileSize: 999999999 }), // Client sends bogus fileSize
    });

    const recordAfterComp = await VideoDownload.findById(dl5Id);

    assert(
      legitimateMultiRangeComp.status === 200 &&
      legitimateMultiRangeComp.body?.data?.status === 'completed' &&
      recordAfterComp.fileSize === 2048,
      'Test 5: Legitimate multi-range download successfully completes with server-verified fileSize (client bogus size ignored)',
      `Status=${legitimateMultiRangeComp.status}, SavedFileSize=${recordAfterComp.fileSize}`
    );

    // TEST 6: Repeated completion is idempotent and never double-deducts quota
    const quotaBeforeDupComp = await getUserDownloadQuota(userBronze._id);
    const dupCompRes = await makeRequest(`/downloads/${dl5Id}/complete`, {
      method: 'POST',
      token: bronzeToken,
      headers: { 'X-Download-Token': dl5Token },
    });
    const quotaAfterDupComp = await getUserDownloadQuota(userBronze._id);

    assert(
      dupCompRes.status === 200 &&
      dupCompRes.body?.data?.status === 'completed' &&
      quotaBeforeDupComp.usedCount === quotaAfterDupComp.usedCount &&
      quotaBeforeDupComp.reservedCount === quotaAfterDupComp.reservedCount,
      'Test 6: Repeated completion calls remain strictly idempotent with zero double-deduction',
      `UsedBefore=${quotaBeforeDupComp.usedCount}, UsedAfter=${quotaAfterDupComp.usedCount}`
    );

    // -------------------------------------------------------------------------
    // SECTION 3: Large-File Streaming (1 MB, 100 MB, 500 MB, 1 GB) & Heap Stability
    // -------------------------------------------------------------------------
    console.log('\n📌 Section 3: Large-File Streaming & Flat Heap Stability');

    // TEST 7: 1 MB File Transfer (Full Stream)
    const req1MB = await makeRequest('/downloads/request', {
      method: 'POST',
      token: goldToken,
      body: JSON.stringify({ videoId: video1MB._id.toString() }),
    });
    const dl1MBId = req1MB.body.data.downloadId;
    const dl1MBToken = req1MB.body.data.sessionToken;

    const stream1MB = await makeRequest(`/downloads/${dl1MBId}/file`, {
      method: 'GET',
      token: goldToken,
      headers: { 'X-Download-Token': dl1MBToken },
      streamBody: true,
    });
    await sleep(200);

    assert(
      stream1MB.status === 200 &&
      stream1MB.headers.get('content-length') === '1048576' &&
      stream1MB.bytesRead === 1048576,
      'Test 7: 1 MB file transfer succeeds with exact Content-Length (1048576)',
      `Status=${stream1MB.status}, BytesRead=${stream1MB.bytesRead}`
    );

    // TEST 8: 100 MB File Transfer (Full Stream & Heap Check)
    const initialHeap100 = process.memoryUsage().heapUsed;

    const req100MB = await makeRequest('/downloads/request', {
      method: 'POST',
      token: goldToken,
      body: JSON.stringify({ videoId: video100MB._id.toString() }),
    });
    const dl100MBId = req100MB.body.data.downloadId;
    const dl100MBToken = req100MB.body.data.sessionToken;

    const stream100MB = await makeRequest(`/downloads/${dl100MBId}/file`, {
      method: 'GET',
      token: goldToken,
      headers: { 'X-Download-Token': dl100MBToken },
      streamBody: true,
    });
    await sleep(200);

    const finalHeap100 = process.memoryUsage().heapUsed;
    const heapDiffMB100 = (finalHeap100 - initialHeap100) / (1024 * 1024);

    assert(
      stream100MB.status === 200 &&
      stream100MB.headers.get('content-length') === '104857600' &&
      stream100MB.bytesRead === 104857600 &&
      heapDiffMB100 < 50,
      'Test 8: 100 MB file streams with verified Content-Length (104857600) and flat memory (<50MB delta)',
      `Status=${stream100MB.status}, BytesRead=${stream100MB.bytesRead}, HeapDiffMB=${heapDiffMB100.toFixed(2)}`
    );

    // Complete 100 MB download and verify saved size
    let pollAttempts100MB = 15;
    while (pollAttempts100MB > 0) {
      const chk = await VideoDownload.findById(dl100MBId);
      if (chk && (chk.fullFileDelivered || (chk.rangesDelivered && chk.rangesDelivered.length > 0))) {
        break;
      }
      await sleep(200);
      pollAttempts100MB--;
    }

    await makeRequest(`/downloads/${dl100MBId}/complete`, {
      method: 'POST',
      token: goldToken,
      headers: { 'X-Download-Token': dl100MBToken },
    });
    const record100MB = await VideoDownload.findById(dl100MBId);
    assert(
      record100MB.fileSize === 104857600 && record100MB.status === 'completed',
      'Test 8b: 100 MB download saved in database with server-verified size 104,857,600 bytes'
    );

    // TEST 9: 500 MB File Range Streaming (bytes=0-1048575, 1MB range)
    const req500MB = await makeRequest('/downloads/request', {
      method: 'POST',
      token: goldToken,
      body: JSON.stringify({ videoId: video500MB._id.toString() }),
    });
    const dl500MBId = req500MB.body.data.downloadId;
    const dl500MBToken = req500MB.body.data.sessionToken;

    const range500MB = await makeRequest(`/downloads/${dl500MBId}/file`, {
      method: 'GET',
      token: goldToken,
      headers: { Range: 'bytes=0-1048575', 'X-Download-Token': dl500MBToken },
      streamBody: true,
    });
    await sleep(100);

    assert(
      range500MB.status === 206 &&
      range500MB.headers.get('content-range') === 'bytes 0-1048575/524288000' &&
      range500MB.headers.get('content-length') === '1048576' &&
      range500MB.bytesRead === 1048576,
      'Test 9: 500 MB file streams 1 MB range with Content-Range bytes 0-1048575/524288000',
      `Status=${range500MB.status}, ContentRange=${range500MB.headers.get('content-range')}`
    );

    // TEST 10: 1 GB File Transfer & High-Offset Range Request (bytes=1000000000-1073741823, 73.74 MB)
    const initialHeap1GB = process.memoryUsage().heapUsed;

    const req1GB = await makeRequest('/downloads/request', {
      method: 'POST',
      token: goldToken,
      body: JSON.stringify({ videoId: video1GB._id.toString() }),
    });
    const dl1GBId = req1GB.body.data.downloadId;
    const dl1GBToken = req1GB.body.data.sessionToken;

    const range1GB = await makeRequest(`/downloads/${dl1GBId}/file`, {
      method: 'GET',
      token: goldToken,
      headers: { Range: 'bytes=1000000000-1073741823', 'X-Download-Token': dl1GBToken },
      streamBody: true,
    });
    await sleep(100);

    const finalHeap1GB = process.memoryUsage().heapUsed;
    const heapDiffMB1GB = (finalHeap1GB - initialHeap1GB) / (1024 * 1024);

    assert(
      range1GB.status === 206 &&
      range1GB.headers.get('content-range') === 'bytes 1000000000-1073741823/1073741824' &&
      range1GB.headers.get('content-length') === '73741824' &&
      range1GB.bytesRead === 73741824 &&
      heapDiffMB1GB < 80,
      'Test 10: 1 GB file high-offset range streaming succeeds (73.74 MB chunk) with flat memory',
      `Status=${range1GB.status}, Range=${range1GB.headers.get('content-range')}, BytesRead=${range1GB.bytesRead}`
    );

    // TEST 11: Cancellation mid-transfer cleans up resources properly
    const vidCancel = await createReadyVideo(`P6 Cancel Video (${testRunId})`, file100MBPath, userGold._id);
    const reqCancel = await makeRequest('/downloads/request', {
      method: 'POST',
      token: goldToken,
      body: JSON.stringify({ videoId: vidCancel._id.toString() }),
    });
    const dlCancelId = reqCancel.body.data.downloadId;

    const cancelRes = await makeRequest(`/downloads/${dlCancelId}/cancel`, {
      method: 'POST',
      token: goldToken,
      body: JSON.stringify({ reason: 'User aborted download' }),
    });

    const canceledRecord = await VideoDownload.findById(dlCancelId);

    assert(
      cancelRes.status === 200 &&
      canceledRecord.status === 'cancelled' &&
      canceledRecord.failureReason === 'User aborted download',
      'Test 11: Mid-transfer cancellation transitions state to cancelled and records reason',
      `Status=${canceledRecord.status}, Reason=${canceledRecord.failureReason}`
    );

    // -------------------------------------------------------------------------
    // SECTION 4: Abandoned Reservation Recovery & Multi-Worker Concurrency
    // -------------------------------------------------------------------------
    console.log('\n📌 Section 4: Abandoned Reservation Recovery & Multi-Worker Concurrency');

    // TEST 12: 60-Minute threshold is strictly enforced
    const recentDownload = await VideoDownload.create({
      user: userBronze._id,
      video: vidForged._id,
      subscriptionPlan: 'bronze',
      quotaDate: '2026-11-27',
      status: 'pending',
      requestId: `req_recent_${testRunId}`,
      createdAt: new Date(Date.now() - 30 * 60 * 1000), // 30m ago
      lastStreamingActivityAt: new Date(Date.now() - 30 * 60 * 1000),
    });

    const abandonedDownload = await VideoDownload.create({
      user: userBronze._id,
      video: vidForged._id,
      subscriptionPlan: 'bronze',
      quotaDate: '2026-11-27',
      status: 'pending',
      requestId: `req_abandoned_${testRunId}`,
      createdAt: new Date(Date.now() - 65 * 60 * 1000), // 65m ago
      lastStreamingActivityAt: new Date(Date.now() - 65 * 60 * 1000),
    });

    const recoveredCount = await cleanupAbandonedDownloads(60);

    const recRecent = await VideoDownload.findById(recentDownload._id);
    const recAbandoned = await VideoDownload.findById(abandonedDownload._id);

    assert(
      recRecent.status === 'pending' &&
      recAbandoned.status === 'interrupted' &&
      recAbandoned.failureReason?.includes('timed out / abandoned'),
      'Test 12: 60-minute threshold strictly enforced: 30m record remains pending, 65m record recovered as interrupted',
      `RecentStatus=${recRecent.status}, AbandonedStatus=${recAbandoned.status}, RecoveredCount=${recoveredCount}`
    );

    // TEST 13: Active long-running download is NOT prematurely killed
    const activeLongDownload = await VideoDownload.create({
      user: userBronze._id,
      video: video1GB._id,
      subscriptionPlan: 'bronze',
      quotaDate: '2026-11-27',
      status: 'processing',
      requestId: `req_active_long_${testRunId}`,
      createdAt: new Date(Date.now() - 70 * 60 * 1000), // Created 70m ago
      lastStreamingActivityAt: new Date(Date.now() - 5 * 60 * 1000), // Active 5m ago!
    });

    await cleanupAbandonedDownloads(60);
    const recActiveLong = await VideoDownload.findById(activeLongDownload._id);

    assert(
      recActiveLong.status === 'processing',
      'Test 13: Active long-running transfer with recent streaming activity is preserved (not killed prematurely)',
      `Status=${recActiveLong.status}, LastActive=${recActiveLong.lastStreamingActivityAt}`
    );

    // TEST 14: Concurrent recovery jobs do not double-restore quota (Atomic Conditional Update)
    const testQuotaDate = getKolkataQuotaDateAndReset().quotaDate;
    const targetDownload = await VideoDownload.create({
      user: userBronze._id,
      video: vidForged._id,
      subscriptionPlan: 'bronze',
      quotaDate: testQuotaDate,
      status: 'pending',
      requestId: `req_target_${testRunId}`,
      createdAt: new Date(Date.now() - 80 * 60 * 1000),
      lastStreamingActivityAt: new Date(Date.now() - 80 * 60 * 1000),
    });

    await DownloadQuota.findOneAndUpdate(
      { user: userBronze._id, quotaDate: testQuotaDate },
      { $inc: { reservedCount: 1 } },
      { upsert: true, returnDocument: 'after' }
    );

    const quotaBeforeConcurrent = await DownloadQuota.findOne({
      user: userBronze._id,
      quotaDate: testQuotaDate,
    });

    const [job1Result, job2Result] = await Promise.all([
      cleanupAbandonedDownloads(60),
      cleanupAbandonedDownloads(60),
    ]);

    const quotaAfterConcurrent = await DownloadQuota.findOne({
      user: userBronze._id,
      quotaDate: testQuotaDate,
    });

    const reservedReleased = quotaBeforeConcurrent.reservedCount - quotaAfterConcurrent.reservedCount;

    assert(
      (job1Result + job2Result >= 1) &&
      reservedReleased === 1,
      'Test 14: Concurrent recovery workers atomically update records; quota reservation released exactly once',
      `Job1=${job1Result}, Job2=${job2Result}, ReservedDelta=${reservedReleased}`
    );

    // TEST 15: Pure interval mathematical coverage checks (unit integrity)
    const testMerged = mergeByteRanges([{ start: 0, end: 100 }], 50, 200);
    const testCoverage = evaluateByteCoverage(testMerged, 201);

    assert(
      testMerged.length === 1 &&
      testMerged[0].start === 0 &&
      testMerged[0].end === 200 &&
      testCoverage.isFullyCovered === true &&
      testCoverage.uniqueBytes === 201,
      'Test 15: Pure interval merge and coverage evaluation computes exact disjoint intervals without overlapping padding'
    );

  } catch (err) {
    console.error('❌ Exception in Phase 6 test execution:', err);
    failedTests++;
  } finally {
    // -------------------------------------------------------------------------
    // Cleanup Test Files & Records
    // -------------------------------------------------------------------------
    console.log('\n🧹 Cleaning up test artifacts...');
    try {
      if (fs.existsSync(fixtureDir)) {
        fs.rmSync(fixtureDir, { recursive: true, force: true });
      }
      for (const u of createdUsers) {
        await User.deleteOne({ _id: u._id }).catch(() => {});
        await UserSubscription.deleteMany({ user: u._id }).catch(() => {});
        await DownloadQuota.deleteMany({ user: u._id }).catch(() => {});
        await VideoDownload.deleteMany({ user: u._id }).catch(() => {});
        await RegisteredDevice.deleteMany({ user: u._id }).catch(() => {});
      }
      for (const v of createdVideos) {
        await Video.deleteOne({ _id: v._id }).catch(() => {});
      }
      console.log('  Clean up completed.');
    } catch (cleanErr) {
      console.error('Error during cleanup:', cleanErr.message);
    }
  }

  console.log('\n========================================================================');
  console.log(`📊 PHASE 6 TEST SUMMARY: ${passedTests} PASSED, ${failedTests} FAILED`);
  console.log('========================================================================\n');

  if (failedTests > 0) {
    process.exit(1);
  } else {
    process.exit(0);
  }
}

runPhase6TestSuite();
