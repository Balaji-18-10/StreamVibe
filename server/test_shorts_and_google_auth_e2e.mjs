import http from 'http';
import https from 'https';

const API_BASE = 'http://localhost:5000/api/v1';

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

async function runTests() {
  console.log('==================================================================');
  console.log(' STREAMVIBE SHORTS & GOOGLE AUTH VERIFICATION SUITE');
  console.log('==================================================================\n');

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

  // ─── TEST GROUP 1: Health & DB Connectivity ───────────────────
  console.log('\n[1] Health Check & Database State');
  const health = await fetchJson('http://localhost:5000/api/health');
  assert(health.status === 200, 'API health endpoint returns 200 OK');
  assert(health.data?.database?.status === 'connected', 'MongoDB Atlas status is "connected"');
  assert(health.data?.database?.name === 'youtube_clone', 'Connected to "youtube_clone" database');
  assert(health.data?.authProviders?.google === true, 'Google OAuth provider is configured and detected');

  // ─── TEST GROUP 2: Shorts API Verification ────────────────────
  console.log('\n[2] Shorts Feed API Endpoint (GET /api/v1/videos/shorts)');
  const shortsRes = await fetchJson(`${API_BASE}/videos/shorts?limit=20`);
  assert(shortsRes.status === 200, 'Shorts feed returns 200 OK');
  assert(shortsRes.data?.success === true, 'Shorts feed response success is true');

  const shorts = shortsRes.data?.data?.videos || [];
  assert(shorts.length >= 7, `Retrieved ${shorts.length} shorts (expected >= 7)`);

  const YOUTUBE_FORBIDDEN_IDS = ['pAnGwRiQ4-4', 'nQdXp6HKKik', 's6hyMnMW-hc', 'mAU2o3xYh0k', 'bIr9h7jtXXk'];
  const hasYouTubeShorts = shorts.some((s) =>
    YOUTUBE_FORBIDDEN_IDS.some((ytId) => s.videoFile?.url?.includes(ytId) || s.youtubeVideoId === ytId)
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

  // ─── TEST GROUP 4: Database Safety & Preservation ─────────────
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
  
  // 5a. Missing token
  const noTokenRes = await fetchJson(`${API_BASE}/auth/google`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: {},
  });
  assert(noTokenRes.status === 400, 'Returns 400 when Google ID token is omitted');
  assert(noTokenRes.data?.message?.includes('required'), 'Returns descriptive error for missing token');

  // 5b. Invalid token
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
    process.exit(1);
  }
}

runTests().catch((err) => {
  console.error('Fatal test runner error:', err);
  process.exit(1);
});
