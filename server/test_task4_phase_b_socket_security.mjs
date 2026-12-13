import dns from 'dns';
import dotenv from 'dotenv';
import mongoose from 'mongoose';
import { io } from '../client/node_modules/socket.io-client/build/esm/index.js';

dotenv.config();
dns.setServers(['8.8.8.8', '1.1.1.1']);

import { connectDB } from './src/config/db.js';
import User from './src/models/User.model.js';
import Playlist from './src/models/Playlist.model.js';
import UserSession from './src/models/UserSession.model.js';
import TrustedDevice from './src/models/TrustedDevice.model.js';
import LoginAttempt from './src/models/LoginAttempt.model.js';
import Video from './src/models/Video.model.js';
import ChatMessage from './src/models/ChatMessage.model.js';
import { generateAccessToken, verifyAccessToken } from './src/utils/jwt.js';

const BASE_URL = 'http://localhost:5000/api/v1';
const SOCKET_URL = 'http://localhost:5000';

let passed = 0;
let failed = 0;

function assert(condition, name, detail = '') {
  if (condition) {
    console.log(`  ✅ [PASS] ${name}${detail ? ` (${detail})` : ''}`);
    passed++;
  } else {
    console.error(`  ❌ [FAIL] ${name}${detail ? ` — ${detail}` : ''}`);
    failed++;
  }
}

async function httpJson(path, options = {}) {
  const res = await fetch(`${BASE_URL}${path}`, options);
  const text = await res.text();
  let data = null;
  try {
    data = JSON.parse(text);
  } catch {
    data = { rawText: text };
  }
  return { status: res.status, data, headers: res.headers };
}

function extractCookiePair(headers, cookieName) {
  const list = typeof headers.getSetCookie === 'function'
    ? headers.getSetCookie()
    : [headers.get('set-cookie')].filter(Boolean);
  for (const raw of list) {
    const first = String(raw || '').split(';')[0].trim();
    if (first.startsWith(`${cookieName}=`)) {
      return first;
    }
  }
  return '';
}

function connectSocket(token = null, extraHeaders = {}) {
  return new Promise((resolve) => {
    const opts = {
      transports: ['websocket'],
      reconnection: false,
      timeout: 5000,
    };
    if (token !== null) {
      opts.auth = { token };
    }
    if (Object.keys(extraHeaders).length > 0) {
      opts.extraHeaders = extraHeaders;
    }

    const client = io(SOCKET_URL, opts);
    let settled = false;

    const finish = (result) => {
      if (!settled) {
        settled = true;
        resolve({ ...result, client });
      }
    };

    client.on('connect', () => finish({ connected: true }));
    client.on('connect_error', (err) => {
      client.close();
      finish({ connected: false, error: err?.message || 'connect_error' });
    });

    setTimeout(() => {
      if (!settled) {
        client.close();
        finish({ connected: false, error: 'timeout' });
      }
    }, 6000);
  });
}

async function runSocketSecurityTests() {
  const runId = `t4bsock_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  const createdUserIds = [];
  const createdVideoIds = [];
  const liveSockets = [];

  console.log('\n================================================================================');
  console.log('🔌 STREAMVIBE TASK 4 (PHASE B FOLLOW-UP): SOCKET.IO SESSION REVOCATION SUITE');
  console.log('================================================================================\n');

  try {
    await connectDB();

    const pass = 'SocketPass!123';
    const regA = await httpJson('/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        displayName: `Socket User A ${runId}`,
        username: `sa_${runId}`,
        email: `sa_${runId}@example.invalid`,
        password: pass,
      }),
    });
    const regB = await httpJson('/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        displayName: `Socket User B ${runId}`,
        username: `sb_${runId}`,
        email: `sb_${runId}@example.invalid`,
        password: pass,
      }),
    });

    const userA = regA.data?.data?.user;
    const userB = regB.data?.data?.user;
    const trustCookieA = extractCookiePair(regA.headers, 'sv_trusted_device');
    if (userA?._id) createdUserIds.push(userA._id);
    if (userB?._id) createdUserIds.push(userB._id);

    // Login second session for User A (so User A has Session 1 + Session 2)
    const loginA2 = await httpJson('/auth/login', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(trustCookieA ? { Cookie: trustCookieA } : {}),
      },
      body: JSON.stringify({ identifier: userA.email, password: pass }),
    });

    const tokenA1 = regA.data?.data?.accessToken;
    const tokenA2 = loginA2.data?.data?.accessToken;
    const tokenB1 = regB.data?.data?.accessToken;

    const sidA1 = verifyAccessToken(tokenA1).sid;
    const sidA2 = verifyAccessToken(tokenA2).sid;
    const sidB1 = verifyAccessToken(tokenB1).sid;

    // ─── Test 1: Valid session connects cleanly ───
    const connA1 = await connectSocket(tokenA1);
    const connA2 = await connectSocket(tokenA2);
    if (connA1.connected) liveSockets.push(connA1.client);
    if (connA2.connected) liveSockets.push(connA2.client);

    assert(
      connA1.connected && connA2.connected,
      'Test 1: Valid multi-device sessions connect to Socket.IO cleanly'
    );

    // ─── Test 2: Already-connected socket disconnects immediately when its session is revoked ───
    const disconnectedA1Promise = new Promise((resolve) => {
      let sawRevokedEvent = false;
      connA1.client.on('session:revoked', () => {
        sawRevokedEvent = true;
      });
      connA1.client.on('disconnect', (reason) => {
        resolve({ disconnected: true, reason, sawRevokedEvent });
      });
      setTimeout(() => resolve({ disconnected: false, sawRevokedEvent }), 4000);
    });

    // Revoke ONLY Session A1 via API logout
    const logoutA1Res = await httpJson('/auth/logout', {
      method: 'POST',
      headers: { Authorization: `Bearer ${tokenA1}` },
    });
    const a1DisconnectOutcome = await disconnectedA1Promise;

    assert(
      logoutA1Res.status === 200 &&
        a1DisconnectOutcome.disconnected === true &&
        connA2.client.connected === true,
      'Test 2: Revoking Session A1 disconnects A1 live socket immediately while leaving Session A2 connected'
    );

    // ─── Test 3: Revoked session cannot establish a new socket connection ───
    const reconnectA1 = await connectSocket(tokenA1);
    assert(
      !reconnectA1.connected && reconnectA1.error?.includes('Authentication error'),
      'Test 3: Revoked session cannot open a new Socket.IO connection',
      reconnectA1.error
    );

    // ─── Test 4: Expired session cannot establish a new socket connection ───
    const loginA3 = await httpJson('/auth/login', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(trustCookieA ? { Cookie: trustCookieA } : {}),
      },
      body: JSON.stringify({ identifier: userA.email, password: pass }),
    });
    const tokenA3 = loginA3.data?.data?.accessToken;
    const sidA3 = verifyAccessToken(tokenA3).sid;

    await UserSession.updateOne(
      { sid: sidA3 },
      { $set: { expiresAt: new Date(Date.now() - 5000) } }
    );
    const connA3Expired = await connectSocket(tokenA3);
    assert(
      !connA3Expired.connected && connA3Expired.error?.includes('Authentication error'),
      'Test 4: Expired UserSession (expiresAt <= now) cannot connect even before TTL purge',
      connA3Expired.error
    );

    // ─── Test 5: Nonexistent sid cannot connect ───
    const nonexistentSidToken = generateAccessToken({
      _id: userA._id,
      username: userA.username,
      email: userA.email,
      role: userA.role,
      sid: `nonexistent_sid_${runId}`,
    });
    const connNonexistent = await connectSocket(nonexistentSidToken);
    assert(
      !connNonexistent.connected && connNonexistent.error?.includes('Authentication error'),
      'Test 5: JWT with nonexistent sid is rejected during Socket.IO handshake'
    );

    // ─── Test 6: Session belonging to another user cannot connect ───
    const crossUserSidToken = generateAccessToken({
      _id: userA._id,
      username: userA.username,
      email: userA.email,
      role: userA.role,
      sid: sidB1,
    });
    const connCrossUser = await connectSocket(crossUserSidToken);
    assert(
      !connCrossUser.connected && connCrossUser.error?.includes('Authentication error'),
      'Test 6: JWT pairing User A userId with User B sid is rejected during Socket.IO handshake'
    );

    // ─── Test 7: Download token is rejected for socket auth ───
    const connDlToken = await connectSocket(`dl_sec_fake_${runId}`);
    assert(
      !connDlToken.connected && connDlToken.error?.includes('Download tokens cannot be used'),
      'Test 7: Download tokens (dl_sec_*) are rejected during Socket.IO handshake'
    );

    // ─── Test 8: Per-event enforcement drops connected socket if session revoked directly in DB ───
    const video = await Video.create({
      title: `Socket Test Video ${runId}`,
      description: 'Live chat test',
      videoFile: { url: 'https://res.cloudinary.com/demo/video/upload/sample.mp4', duration: 20 },
      thumbnail: { url: 'https://res.cloudinary.com/demo/image/upload/sample.jpg' },
      owner: userA._id,
      visibility: 'public',
      isPublished: true,
    });
    createdVideoIds.push(video._id);

    const connB1 = await connectSocket(tokenB1);
    if (connB1.connected) liveSockets.push(connB1.client);

    // Valid chat:join and chat:message on active Session A2 & B1
    const joinA2 = await new Promise((resolve) =>
      connA2.client.emit('chat:join', { videoId: String(video._id) }, resolve)
    );
    const joinB1 = await new Promise((resolve) =>
      connB1.client.emit('chat:join', { videoId: String(video._id) }, resolve)
    );
    const sendA2 = await new Promise((resolve) =>
      connA2.client.emit('chat:message', { videoId: String(video._id), message: 'Hello live chat!' }, resolve)
    );

    assert(
      connB1.connected && joinA2?.success && joinB1?.success && sendA2?.success,
      'Test 8: Valid authenticated sessions join chat and send live chat messages normally'
    );

    // Revoke B1 directly in MongoDB (simulating remote instance / direct DB revocation)
    await UserSession.updateOne(
      { sid: sidB1 },
      { $set: { isRevoked: true, revokedAt: new Date() } }
    );

    const sendAfterDbRevoke = await new Promise((resolve) => {
      connB1.client.emit(
        'chat:message',
        { videoId: String(video._id), message: 'Should fail after DB revoke' },
        resolve
      );
    });
    assert(
      sendAfterDbRevoke?.success === false && sendAfterDbRevoke?.code === 'SESSION_REVOKED',
      'Test 9: Already-connected socket is rejected and disconnected on chat event if session was revoked directly in DB'
    );

    // ─── Test 10: Guest read-only connection still works, legacy sid-less token obeys sessionsRevokedAt ───
    const guestConn = await connectSocket(null);
    if (guestConn.connected) liveSockets.push(guestConn.client);
    const legacySidLess = generateAccessToken({ _id: userA._id, role: userA.role });
    const legacyConnBeforeRevoke = await connectSocket(legacySidLess);
    if (legacyConnBeforeRevoke.connected) legacyConnBeforeRevoke.client.close();

    // Global revoke-all on User A invalidates legacy sid-less token too (1s future stamp for same-second iat check)
    await User.updateOne(
      { _id: userA._id },
      { $set: { sessionsRevokedAt: new Date(Date.now() + 2000) } }
    );
    const legacyConnAfterGlobalRevoke = await connectSocket(legacySidLess);

    assert(
      guestConn.connected &&
        legacyConnBeforeRevoke.connected &&
        !legacyConnAfterGlobalRevoke.connected,
      'Test 10: Guest connections preserved and legacy sid-less tokens respect global sessionsRevokedAt policy'
    );
  } finally {
    for (const sock of liveSockets) {
      try {
        sock.close();
      } catch {}
    }
    await Promise.all([
      ChatMessage.deleteMany({ video: { $in: createdVideoIds } }).catch(() => {}),
      Video.deleteMany({ _id: { $in: createdVideoIds } }).catch(() => {}),
      Playlist.deleteMany({ owner: { $in: createdUserIds } }).catch(() => {}),
      UserSession.deleteMany({ userId: { $in: createdUserIds } }).catch(() => {}),
      TrustedDevice.deleteMany({ userId: { $in: createdUserIds } }).catch(() => {}),
      LoginAttempt.deleteMany({ userId: { $in: createdUserIds } }).catch(() => {}),
      User.deleteMany({ _id: { $in: createdUserIds } }).catch(() => {}),
    ]);
    await mongoose.disconnect().catch(() => {});
  }

  console.log('\n--------------------------------------------------------------------------------');
  console.log(`📊 Socket Security Summary: ${passed} passed, ${failed} failed (Total: ${passed + failed})`);
  console.log('--------------------------------------------------------------------------------\n');

  if (failed > 0) {
    process.exitCode = 1;
  }
}

runSocketSecurityTests().catch((err) => {
  console.error('❌ Fatal error in Socket.IO security test suite:', err);
  process.exitCode = 1;
});
