const API_BASE = 'http://localhost:5000/api/v1';

async function getJson(url) {
  const res = await fetch(url);
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`HTTP ${res.status} from ${url}: ${text}`);
  }
  return res.json();
}

async function testAttribution() {
  console.log('=== STARTING END-TO-END ATTRIBUTION VERIFICATION ===\n');

  // Test 1: Home Feed Videos
  console.log('1. Checking Home Feed Videos (/api/v1/videos)...');
  const homeRes = await getJson(`${API_BASE}/videos?page=1&limit=24`);
  if (!homeRes.success) throw new Error('Failed to fetch home videos');
  const homeVideos = homeRes.data.videos;
  console.log(`Retrieved ${homeVideos.length} videos from Home feed.`);

  let ytCount = 0;
  let cloudinaryCount = 0;
  for (const v of homeVideos) {
    if (v.source === 'youtube') {
      ytCount++;
      const ytTitle = v.youtubeChannel?.channelTitle;
      console.log(`  [YouTube] "${v.title.slice(0, 40)}" -> Channel: "${ytTitle}" (Owner: @${v.owner?.username})`);
      if (!ytTitle) {
        throw new Error(`YouTube video "${v.title}" missing youtubeChannel.channelTitle!`);
      }
    } else if (v.source === 'cloudinary') {
      cloudinaryCount++;
      const uploader = v.owner?.displayName || v.owner?.username;
      // Ensure no YouTube creator names are assigned to non-YouTube videos
      const ytCreators = ['mrbeast', 'mrwhosetheboss', 'villagecooking', 'speeduniverse', 'vjsiddhuvlogs'];
      if (ytCreators.includes(v.owner?.username?.toLowerCase())) {
        throw new Error(`Cloudinary video "${v.title}" incorrectly assigned to YouTube creator @${v.owner?.username}!`);
      }
    } else {
      throw new Error(`Unexpected source "${v.source}" on Home feed video "${v.title}"`);
    }
  }
  console.log(`  Passed: ${ytCount} YouTube videos and ${cloudinaryCount} Cloudinary videos validated on Home feed.\n`);

  // Test 2: Shorts Feed
  console.log('2. Checking Shorts Feed (/api/v1/videos/shorts)...');
  const shortsRes = await getJson(`${API_BASE}/videos/shorts`);
  if (!shortsRes.success) throw new Error('Failed to fetch shorts');
  const shorts = shortsRes.data.videos;
  console.log(`Retrieved ${shorts.length} Shorts.`);

  const ytUsernames = ['mrbeast', 'mrwhosetheboss', 'villagecooking', 'speeduniverse', 'vjsiddhuvlogs'];
  for (const s of shorts) {
    console.log(`  [Short] "${s.title}" -> Creator: ${s.owner?.displayName} (@${s.owner?.username}) [source: ${s.source}]`);
    if (s.source !== 'shorts') {
      throw new Error(`Short "${s.title}" has source "${s.source}", expected "shorts"!`);
    }
    if (ytUsernames.includes(s.owner?.username?.toLowerCase())) {
      throw new Error(`Short "${s.title}" is incorrectly attributed to YouTube creator @${s.owner?.username}!`);
    }
    if (!s.owner?.displayName || !s.owner?.username) {
      throw new Error(`Short "${s.title}" missing owner displayName or username!`);
    }
  }
  console.log(`  Passed: All ${shorts.length} Shorts have authentic StreamVibe creator attribution.\n`);

  // Test 3: Watch Page Details
  console.log('3. Checking Watch Page Video Attribution (/api/v1/videos/:id)...');
  const testYt = homeVideos.find(v => v.source === 'youtube');
  if (testYt) {
    const ytDetail = (await getJson(`${API_BASE}/videos/${testYt._id}`)).data.video;
    console.log(`  YouTube Video: "${ytDetail.title}"`);
    console.log(`    Source: ${ytDetail.source}`);
    console.log(`    Channel: ${ytDetail.youtubeChannel?.channelTitle}`);
    console.log(`    Owner: ${ytDetail.owner?.displayName} (@${ytDetail.owner?.username})`);
    if (ytDetail.source !== 'youtube' || !ytDetail.youtubeChannel?.channelTitle) {
      throw new Error('Watch page YouTube video attribution failed!');
    }
  }

  const testShort = shorts[0];
  if (testShort) {
    const shortDetail = (await getJson(`${API_BASE}/videos/${testShort._id}`)).data.video;
    console.log(`  Short Video: "${shortDetail.title}"`);
    console.log(`    Source: ${shortDetail.source}`);
    console.log(`    Owner: ${shortDetail.owner?.displayName} (@${shortDetail.owner?.username})`);
    if (shortDetail.source !== 'shorts' || ytUsernames.includes(shortDetail.owner?.username)) {
      throw new Error('Watch page Short attribution failed!');
    }
  }
  console.log('  Passed: Watch page attribution validated.\n');

  // Test 4: Channel Pages
  console.log('4. Checking Channel Pages (/api/v1/users/:username & /api/v1/videos/channel/:username)...');
  // Check Balaji channel
  const balajiRes = await getJson(`${API_BASE}/users/balaji_18`);
  console.log(`  Channel @balaji_18: ${balajiRes.data.channel.displayName}`);
  const balajiVideos = (await getJson(`${API_BASE}/videos/channel/balaji_18`)).data.videos;
  console.log(`    Videos/Shorts on @balaji_18: ${balajiVideos.length}`);

  // Check MrBeast channel (should only have YouTube video, NO shorts)
  const mrbeastRes = await getJson(`${API_BASE}/users/mrbeast`);
  console.log(`  Channel @mrbeast: ${mrbeastRes.data.channel.displayName}`);
  const mrbeastVideos = (await getJson(`${API_BASE}/videos/channel/mrbeast`)).data.videos;
  const mrbeastShorts = (await getJson(`${API_BASE}/videos/channel/mrbeast?type=short`)).data.videos;
  console.log(`    Regular videos on @mrbeast: ${mrbeastVideos.length}`);
  console.log(`    Shorts on @mrbeast: ${mrbeastShorts.length}`);
  if (mrbeastShorts.length > 0) {
    throw new Error('MrBeast channel has shorts attributed to him when they are not his!');
  }

  // Check Culinary Craft channel
  const culinaryRes = await getJson(`${API_BASE}/users/culinary_craft`);
  console.log(`  Channel @culinary_craft: ${culinaryRes.data.channel.displayName}`);
  const culinaryShorts = (await getJson(`${API_BASE}/videos/channel/culinary_craft?type=short`)).data.videos;
  console.log(`    Shorts on @culinary_craft: ${culinaryShorts.length} ("${culinaryShorts[0]?.title}")`);
  if (culinaryShorts.length === 0) {
    throw new Error('Culinary Craft channel has no shorts!');
  }
  console.log('  Passed: Channel pages verified with correct attribution.\n');

  console.log('=== ALL END-TO-END ATTRIBUTION VERIFICATIONS PASSED! ===');
}

testAttribution().catch((err) => {
  console.error('VERIFICATION FAILED:', err.message);
  process.exit(1);
});
