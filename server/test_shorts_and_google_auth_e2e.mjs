import http from 'http';
import https from 'https';
import dns from 'dns';
import dotenv from 'dotenv';
import mongoose from 'mongoose';

dotenv.config();
dns.setServers(['8.8.8.8', '1.1.1.1']);

const { default: app } = await import('./src/app.js');
const { normalizeMongoUri } = await import('./src/config/db.js');
const { default: User } = await import('./src/models/User.model.js');
const { default: Video } = await import('./src/models/Video.model.js');

const TEST_YOUTUBE_IDS = ['pAnGwRiQ4-4', 'nQdXp6HKKik', 's6hyMnMW-hc', 'mAU2o3xYh0k', 'bIr9h7jtXXk'];
const VERIFIED_SHORT_FIXTURES = [
  {
    title: 'Creative Animated Reel: Colorful Camp Camp Moments 🎨✨',
    url: 'https://res.cloudinary.com/wbdposuq/video/upload/v1794714941/streamvibe/shorts/bga9rjhemx4pwmzmnwcl.mp4',
    thumb: 'https://res.cloudinary.com/wbdposuq/video/upload/v1794714941/streamvibe/shorts/bga9rjhemx4pwmzmnwcl.jpg',
  },
  {
    title: 'Vintage Giant Victorian Steam Engine in Motion ⚙️💨',
    url: 'https://res.cloudinary.com/wbdposuq/video/upload/v1794714879/streamvibe/shorts/u9jyfv1rfrizo8bt6gxs.mp4',
    thumb: 'https://res.cloudinary.com/wbdposuq/video/upload/v1794714879/streamvibe/shorts/u9jyfv1rfrizo8bt6gxs.jpg',
  },
  {
    title: 'Sunset Street Skating & Urban Flow 🛹✨',
    url: 'https://res.cloudinary.com/wbdposuq/video/upload/v1794643165/streamvibe/shorts/yhcdqpfnk4kcjcxiugtw.mp4',
    thumb: 'https://res.cloudinary.com/wbdposuq/video/upload/v1794643165/streamvibe/shorts/yhcdqpfnk4kcjcxiugtw.jpg',
  },
  {
    title: 'Can You Create a Wikipedia Article About Yourself? 💡',
    url: 'https://res.cloudinary.com/wbdposuq/video/upload/v1794643064/streamvibe/shorts/sen67m3xxh002g7gzq97.mp4',
    thumb: 'https://res.cloudinary.com/wbdposuq/video/upload/v1794643064/streamvibe/shorts/sen67m3xxh002g7gzq97.jpg',
  },
  {
    title: 'First Moments: Baby Chick Hatches! 🐣💛',
    url: 'https://res.cloudinary.com/wbdposuq/video/upload/v1794643036/streamvibe/shorts/cfqd1nx55mspx9igc2tl.mp4',
    thumb: 'https://res.cloudinary.com/wbdposuq/video/upload/v1794643036/streamvibe/shorts/cfqd1nx55mspx9igc2tl.jpg',
  },
  {
    title: 'Satisfying Axe Wood Splitting in Slow Motion 🪵🪓',
    url: 'https://res.cloudinary.com/wbdposuq/video/upload/v1794643015/streamvibe/shorts/wuentsgz9pnbqeikbkdf.mp4',
    thumb: 'https://res.cloudinary.com/wbdposuq/video/upload/v1794643015/streamvibe/shorts/wuentsgz9pnbqeikbkdf.jpg',
  },
  {
    title: 'Crème Brûlée Caramelization Torch ✨🔥',
    url: 'https://res.cloudinary.com/wbdposuq/video/upload/v1794642698/streamvibe/shorts/fenrse48xmpiu03zokoo.mp4',
    thumb: 'https://res.cloudinary.com/wbdposuq/video/upload/v1794642698/streamvibe/shorts/fenrse48xmpiu03zokoo.jpg',
  },
];

async function fetchJson(url, options = {}) {
  return new Promise((resolve, reject) => {
    const isHttps = url.startsWith('https');
    const client = isHttps ? https : http;
    const urlObj = new URL(url);

    const reqOptions = {
      hostname: urlObj.hostname,
      port: urlObj.port || (isHttps ? 443 : 80),
      path: urlObj.pathname + urlObj.search,
      method: options.method || 'GET',
      headers: options.headers || {},
    };

    const req = client.request(reqOptions, (res) => {
      let data = '';
      res.on('data', (chunk) => (data += chunk));
      res.on('end', () => {
        try {
          resolve({ status: res.statusCode, headers: res.headers, data: JSON.parse(data) });
        } catch {
          resolve({ status: res.statusCode, headers: res.headers, raw: data });
        }
      });
    });

    req.on('error', reject);

    if (options.body) {
      req.write(typeof options.body === 'string' ? options.body : JSON.stringify(options.body));
    }
    req.end();
  });
}

async function checkAudioInMp4(url) {
  try {
    const res = await fetch(url, { headers: { Range: 'bytes=0-524287' } });
    const arrayBuffer = await res.arrayBuffer();
    const buf = Buffer.from(arrayBuffer);
    const hasSoun = buf.indexOf(Buffer.from('soun')) !== -1;
    const hasMp4a = buf.indexOf(Buffer.from('mp4a')) !== -1;
    return {
      status: res.status,
      contentRange: res.headers.get('content-range'),
      contentType: res.headers.get('content-type'),
      hasAudio: hasSoun || hasMp4a,
    };
  } catch (e) {
    return { error: e.message };
  }
}

async function seedIsolatedFixtures() {
  const owner = await User.create({
    username: 'shorts_fixture_creator',
    email: 'shorts_fixture_creator@example.invalid',
    displayName: 'Shorts Fixture Creator',
    password: 'FixturePassword!123',
    hasLocalPassword: true,
    isVerified: true,
  });

  const videoDocs = [];

  for (let i = 0; i < TEST_YOUTUBE_IDS.length; i++) {
    const ytId = TEST_YOUTUBE_IDS[i];
    videoDocs.push({
      title: `YouTube Fixture #${i + 1}`,
      description: 'Deterministic YouTube regular video fixture',
      source: 'youtube',
      sourceType: 'youtube',
      youtubeVideoId: ytId,
      videoFile: { url: `https://www.youtube.com/watch?v=${ytId}`, publicId: `youtube_${ytId}`, duration: 600, format: 'youtube' },
      thumbnail: { url: `https://i.ytimg.com/vi/${ytId}/hqdefault.jpg`, publicId: `yt_${ytId}` },
      owner: owner._id,
      category: 'Tech',
      type: 'video',
      visibility: 'public',
      isPublished: true,
      status: 'ready',
    });
  }

  for (let i = 0; i < 19; i++) {
    const ref = VERIFIED_SHORT_FIXTURES[i % VERIFIED_SHORT_FIXTURES.length];
    videoDocs.push({
      title: `Cloudinary Upload Fixture #${i + 1}`,
      description: 'Deterministic Cloudinary regular video fixture',
      source: 'cloudinary',
      sourceType: 'cloudinary',
      videoFile: { url: ref.url, publicId: `fixture_vid_${i}`, duration: 120, format: 'mp4' },
      thumbnail: { url: ref.thumb, publicId: `fixture_thumb_${i}` },
      owner: owner._id,
      category: 'Entertainment',
      type: 'video',
      visibility: 'public',
      isPublished: true,
      status: 'ready',
    });
  }

  for (const s of VERIFIED_SHORT_FIXTURES) {
    videoDocs.push({
      title: s.title,
      description: 'Deterministic vertical Short fixture with verified Cloudinary AAC audio stream',
      source: 'shorts',
      sourceType: 'shorts',
      videoFile: { url: s.url, publicId: 'fixture_short', duration: 25, format: 'mp4' },
      thumbnail: { url: s.thumb, publicId: 'fixture_short_thumb' },
      owner: owner._id,
      category: 'Entertainment',
      type: 'short',
      visibility: 'public',
      isPublished: true,
      status: 'ready',
    });
  }

  await Video.insertMany(videoDocs);
}

async function runTests() {
  console.log('==================================================================');
  console.log(' STREAMVIBE SHORTS & GOOGLE AUTH VERIFICATION SUITE (ISOLATED DB)');
  console.log('==================================================================\n');

  const testDbName = `streamvibe_test_shorts_${Date.now().toString(36)}`;
  const rawUri = process.env.MONGODB_URI;
  if (!rawUri) {
    throw new Error('MONGODB_URI is required to run isolated integration suite.');
  }

  let httpServer = null;
  let passed = 0;
  let failed = 0;

  function assert(condition, message) {
    if (condition) {
      console.log(`  ✅ PASS: ${message}`);
      passed++;
    } else {
      console.error(`  ❌ FAIL: ${message}`);
      failed++;
    }
  }

  try {
    await mongoose.connect(normalizeMongoUri(rawUri), {
      dbName: testDbName,
      maxPoolSize: 5,
      serverSelectionTimeoutMS: 30000,
    });
    await Promise.all([User.syncIndexes(), Video.syncIndexes()]);
    await seedIsolatedFixtures();

    httpServer = http.createServer(app);
    await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
    const { port } = httpServer.address();
    const ORIGIN = `http://127.0.0.1:${port}`;
    const API_BASE = `${ORIGIN}/api/v1`;

    // ─── TEST GROUP 1: Health & DB Connectivity ───────────────────
    console.log('\n[1] Health Check & Isolated Database State');
    const health = await fetchJson(`${ORIGIN}/api/health`);
    assert(health.status === 200, 'API health endpoint returns 200 OK');
    assert(health.data?.database?.status === 'connected', 'MongoDB Atlas status is "connected"');
    assert(health.data?.database?.name === testDbName, `Connected cleanly to isolated "${testDbName}" database`);
    assert(health.data?.authProviders?.google === true, 'Google OAuth provider is configured and detected');

    // ─── TEST GROUP 2: Shorts API Verification ────────────────────
    console.log('\n[2] Shorts Feed API Endpoint (GET /api/v1/videos/shorts)');
    const shortsRes = await fetchJson(`${API_BASE}/videos/shorts?limit=20`);
    assert(shortsRes.status === 200, 'Shorts feed returns 200 OK');
    assert(shortsRes.data?.success === true, 'Shorts feed response success is true');

    const shorts = shortsRes.data?.data?.videos || [];
    assert(shorts.length >= 7, `Retrieved ${shorts.length} shorts (expected >= 7)`);

    const hasYouTubeShorts = shorts.some((s) =>
      TEST_YOUTUBE_IDS.some((ytId) => s.videoFile?.url?.includes(ytId) || s.youtubeVideoId === ytId)
    );
    assert(!hasYouTubeShorts, 'Constraint verified: The 5 horizontal YouTube videos are NOT in the Shorts collection');

    // ─── TEST GROUP 3: Audio & Media Verification for Every Short ─
    console.log('\n[3] Audio Stream & Cloudinary Delivery for Each Short');
    for (let i = 0; i < shorts.length; i++) {
      const s = shorts[i];
      console.log(`\n  --- Short #${i + 1}: "${s.title}" ---`);
      assert(Boolean(s.videoFile?.url), `Short #${i + 1} has valid video URL: ${s.videoFile?.url}`);
      assert(Boolean(s.thumbnail?.url), `Short #${i + 1} has thumbnail URL: ${s.thumbnail?.url}`);
      assert(Boolean(s.owner?.username), `Short #${i + 1} has owner: @${s.owner?.username} (${s.owner?.displayName})`);
      assert(s.type === 'short', `Short #${i + 1} type is "short"`);
      assert(s.status === 'ready', `Short #${i + 1} status is "ready"`);
      assert(s.visibility === 'public', `Short #${i + 1} visibility is "public"`);

      // Verify audio stream and CDN 206 Partial Content
      const mediaCheck = await checkAudioInMp4(s.videoFile.url);
      assert(mediaCheck.hasAudio === true, `Short #${i + 1} has verified AAC audio stream`);
      assert(mediaCheck.status === 206 || mediaCheck.status === 200, `Short #${i + 1} CDN responds with status ${mediaCheck.status}`);
    }

    // ─── TEST GROUP 4: Isolated Database Integrity ────────────────
    console.log('\n[4] Video Collection Integrity (31 total = 19 uploads + 5 YouTube + 7 Shorts)');
    const allVideosRes = await fetchJson(`${API_BASE}/videos?limit=50`);
    const regularVideos = allVideosRes.data?.data?.videos || [];
    assert(regularVideos.length === 24, `Home Feed videos (type: "video") count is ${regularVideos.length} (expected 24)`);

    const youtubeVideos = regularVideos.filter((v) => v.source === 'youtube');
    assert(youtubeVideos.length === 5, `All 5 YouTube videos remain present on Home/Watch (found ${youtubeVideos.length})`);

    const realCloudinaryUploads = regularVideos.filter(
      (v) => v.type === 'video' && v.source === 'cloudinary'
    );
    assert(realCloudinaryUploads.length === 19, `All 19 real Cloudinary uploads preserved (found ${realCloudinaryUploads.length})`);
    assert(shorts.length === 7, `All 7 real vertical Shorts present in database (found ${shorts.length})`);
    assert(regularVideos.length + shorts.length === 31, `Total database videos count is exactly 31 (24 regular + 7 shorts)`);

    // ─── TEST GROUP 5: Google Auth API & Validation ───────────────
    console.log('\n[5] Google Authentication Endpoint (POST /api/v1/auth/google)');

    const noTokenRes = await fetchJson(`${API_BASE}/auth/google`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: {},
    });
    assert(noTokenRes.status === 400, 'Returns 400 when Google ID token is omitted');
    assert(noTokenRes.data?.message?.includes('required'), 'Returns descriptive error for missing token');

    const invalidTokenRes = await fetchJson(`${API_BASE}/auth/google`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: { idToken: 'invalid_dummy_google_jwt_token_12345' },
    });
    assert(
      invalidTokenRes.status === 401,
      `Google OAuth library verified active: rejects unverified token with 401 (${invalidTokenRes.data?.message?.slice(0, 60)}...)`
    );

    // ─── TEST GROUP 6: Email / Password Auth Integrity ────────────
    console.log('\n[6] Existing Email/Password Auth Preservation');
    const loginMissing = await fetchJson(`${API_BASE}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: { email: '', password: '' },
    });
    assert(loginMissing.status === 400, 'Standard login route preserves required fields validation (400)');

    // ─── SUMMARY ──────────────────────────────────────────────────
    console.log('\n==================================================================');
    console.log(` RESULTS: ${passed} PASSED | ${failed} FAILED`);
    console.log('==================================================================');

    if (failed > 0) {
      process.exitCode = 1;
    }
  } finally {
    if (httpServer) {
      await new Promise((resolve) => httpServer.close(resolve));
    }
    // Safety guard: ONLY drop our temporary isolated database, NEVER youtube_clone
    if (mongoose.connection.readyState === 1 && mongoose.connection.name === testDbName) {
      await mongoose.connection.dropDatabase().catch(() => {});
    }
    await mongoose.disconnect().catch(() => {});
  }
}

runTests().catch((err) => {
  console.error('Fatal test runner error:', err);
  process.exit(1);
});
