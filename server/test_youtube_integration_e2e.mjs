import http from 'http';
import https from 'https';

const API_BASE = 'http://localhost:5000/api/v1';

const EXPECTED_IDS = [
  'pAnGwRiQ4-4',
  'nQdXp6HKKik',
  's6hyMnMW-hc',
  'mAU2o3xYh0k',
  'bIr9h7jtXXk',
];

async function fetchJson(url) {
  return new Promise((resolve, reject) => {
    const client = url.startsWith('https') ? https : http;
    client.get(url, (res) => {
      let data = '';
      res.on('data', (chunk) => (data += chunk));
      res.on('end', () => {
        try {
          resolve({ status: res.statusCode, data: JSON.parse(data) });
        } catch (e) {
          reject(new Error(`Failed to parse JSON from ${url}: ${e.message} - Response: ${data}`));
        }
      });
    }).on('error', reject);
  });
}

async function checkYouTubeOembed(id) {
  return new Promise((resolve) => {
    https.get(`https://www.youtube.com/oembed?url=https://www.youtube.com/watch?v=${id}&format=json`, (res) => {
      let data = '';
      res.on('data', (chunk) => (data += chunk));
      res.on('end', () => {
        try {
          resolve({ id, statusCode: res.statusCode, json: JSON.parse(data) });
        } catch {
          resolve({ id, statusCode: res.statusCode, raw: data });
        }
      });
    }).on('error', (err) => resolve({ id, error: err.message }));
  });
}

async function runE2ETests() {
  console.log('==================================================================');
  console.log(' STREAMVIBE YOUTUBE IFRAME PLAYER INTEGRATION E2E TEST SUITE');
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

  // ─── Step 1: Verify YouTube oEmbed Availability for All 5 Embeds ──────────
  console.log('--- Step 1: Verifying YouTube Embed Availability for All 5 IDs ---');
  for (const id of EXPECTED_IDS) {
    const embedRes = await checkYouTubeOembed(id);
    assert(
      embedRes.statusCode === 200 && embedRes.json?.title,
      `YouTube ID ${id} allows embedding (HTTP 200, Title: "${embedRes.json?.title?.slice(0, 40)}...")`
    );
  }

  // ─── Step 2: Verify Home Feed Video API ────────────────────────────────────
  console.log('\n--- Step 2: Testing Home Feed API (/api/v1/videos) ---');
  const feedRes = await fetchJson(`${API_BASE}/videos?page=1&limit=50`);
  assert(feedRes.status === 200 && feedRes.data?.success, 'Home Feed returns HTTP 200');

  const allFeedVideos = feedRes.data?.data?.videos || [];
  console.log(`Total Videos in Feed: ${allFeedVideos.length}`);

  const ytFeedVideos = allFeedVideos.filter((v) => v.source === 'youtube');
  assert(ytFeedVideos.length === 5, `Home feed contains all 5 YouTube videos (Found: ${ytFeedVideos.length})`);

  for (const expId of EXPECTED_IDS) {
    const found = ytFeedVideos.find((v) => v.youtubeVideoId === expId);
    assert(
      Boolean(found),
      `YouTube Video ${expId} is present in Home feed with correct metadata: "${found?.title?.slice(0, 35)}..."`
    );
    if (found) {
      assert(found.thumbnail?.url?.includes('i.ytimg.com'), `Thumbnail is official YouTube URL: ${found.thumbnail?.url}`);
      assert(found.videoFile?.url?.includes('youtube.com'), `Video URL points to YouTube: ${found.videoFile?.url}`);
      assert(Boolean(found.owner?.displayName), `Owner channel is populated: ${found.owner?.displayName} (@${found.owner?.username})`);
    }
  }

  // ─── Step 3: Verify Watch API for each YouTube Video ──────────────────────
  console.log('\n--- Step 3: Testing Watch Page API (/api/v1/videos/:id) ---');
  for (const ytVid of ytFeedVideos) {
    const watchRes = await fetchJson(`${API_BASE}/videos/${ytVid._id}`);
    assert(watchRes.status === 200 && watchRes.data?.success, `Watch API for "${ytVid.title.slice(0, 30)}" returns HTTP 200`);
    const doc = watchRes.data?.data?.video;
    assert(doc?.source === 'youtube', `Video source is 'youtube' for ${doc?.youtubeVideoId}`);
    assert(doc?.youtubeVideoId === ytVid.youtubeVideoId, `youtubeVideoId matches ${ytVid.youtubeVideoId}`);
    assert(doc?.visibility === 'public' && doc?.isPublished === true, 'Video is public and published');

    // Test recommendations for this video
    const recRes = await fetchJson(`${API_BASE}/videos/${ytVid._id}/recommended`);
    assert(recRes.status === 200 && recRes.data?.success, `Recommendations API for ${ytVid.youtubeVideoId} returns HTTP 200`);
  }

  // ─── Step 4: Verify Real User Uploads are Preserved ────────────────────────
  console.log('\n--- Step 4: Verifying Real User Uploads are Preserved ---');
  const userUploads = allFeedVideos.filter((v) => v.source === 'cloudinary');
  assert(userUploads.length > 0, `Real user-uploaded videos are preserved (Found: ${userUploads.length})`);

  const sampleUpload = userUploads[0];
  console.log(`Sample preserved user upload: "${sampleUpload.title}" (ID: ${sampleUpload._id})`);
  assert(sampleUpload.videoFile?.url?.includes('streamvibe/videos/'), 'Upload points to streamvibe/videos/ Cloudinary bucket');
  assert(sampleUpload.source === 'cloudinary', `Source type is 'cloudinary'`);

  // ─── Step 5: Verify Fake/Demo Videos were Removed ──────────────────────────
  console.log('\n--- Step 5: Verifying Fake/Demo Videos were Removed ---');
  const demoRemaining = allFeedVideos.filter((v) => (v.videoFile?.url || '').includes('res.cloudinary.com/demo/'));
  assert(demoRemaining.length === 0, `All fake/demo Cloudinary videos removed (Found: ${demoRemaining.length})`);

  console.log('\n==================================================================');
  console.log(`🎉 TEST SUMMARY: ${passed} PASSED, ${failed} FAILED`);
  console.log('==================================================================\n');

  if (failed > 0) process.exit(1);
}

runE2ETests().catch((err) => {
  console.error('Test run failed:', err);
  process.exit(1);
});
