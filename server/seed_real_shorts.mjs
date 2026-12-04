import dotenv from 'dotenv';
import mongoose from 'mongoose';
import { normalizeMongoUri } from './src/config/db.js';

dotenv.config();

const shortsData = [
  {
    title: 'Crème Brûlée Caramelization Torch ✨🔥',
    description: 'Crispy caramelized sugar crust created with a high-heat kitchen torch. Listen to that gentle sizzle!',
    category: 'Food',
    tags: ['cooking', 'cremebrulee', 'dessert', 'satisfying', 'shorts'],
    videoFile: {
      url: 'https://res.cloudinary.com/wbdposuq/video/upload/v1794642698/streamvibe/shorts/fenrse48xmpiu03zokoo.mp4',
      publicId: 'streamvibe/shorts/fenrse48xmpiu03zokoo',
      duration: 20.181,
      format: 'mp4',
    },
    thumbnail: {
      url: 'https://res.cloudinary.com/wbdposuq/video/upload/v1794642698/streamvibe/shorts/fenrse48xmpiu03zokoo.jpg',
      publicId: 'streamvibe/shorts/fenrse48xmpiu03zokoo_thumb',
    },
    creatorUsername: 'villagecooking',
    fallbackUsername: 'mrbeast',
    views: 14200,
    likeCount: 980,
  },
  {
    title: 'Satisfying Axe Wood Splitting in Slow Motion 🪵🪓',
    description: 'Crisp, perfectly placed axe strike splitting clean pine firewood with deep timber acoustic resonance.',
    category: 'Entertainment',
    tags: ['asmr', 'woodworking', 'satisfying', 'craft', 'shorts'],
    videoFile: {
      url: 'https://res.cloudinary.com/wbdposuq/video/upload/v1794643015/streamvibe/shorts/wuentsgz9pnbqeikbkdf.mp4',
      publicId: 'streamvibe/shorts/wuentsgz9pnbqeikbkdf',
      duration: 8.174,
      format: 'mp4',
    },
    thumbnail: {
      url: 'https://res.cloudinary.com/wbdposuq/video/upload/v1794643015/streamvibe/shorts/wuentsgz9pnbqeikbkdf.jpg',
      publicId: 'streamvibe/shorts/wuentsgz9pnbqeikbkdf_thumb',
    },
    creatorUsername: 'mrbeast',
    fallbackUsername: 'speeduniverse',
    views: 28500,
    likeCount: 2410,
  },
  {
    title: 'First Moments: Baby Chick Hatches! 🐣💛',
    description: 'A tiny newborn baby chick takes its first look at the world and chirps happily in portrait view.',
    category: 'Travel',
    tags: ['nature', 'animals', 'cute', 'birds', 'shorts'],
    videoFile: {
      url: 'https://res.cloudinary.com/wbdposuq/video/upload/v1794643036/streamvibe/shorts/cfqd1nx55mspx9igc2tl.mp4',
      publicId: 'streamvibe/shorts/cfqd1nx55mspx9igc2tl',
      duration: 24.435,
      format: 'mp4',
    },
    thumbnail: {
      url: 'https://res.cloudinary.com/wbdposuq/video/upload/v1794643036/streamvibe/shorts/cfqd1nx55mspx9igc2tl.jpg',
      publicId: 'streamvibe/shorts/cfqd1nx55mspx9igc2tl_thumb',
    },
    creatorUsername: 'speeduniverse',
    fallbackUsername: 'villagecooking',
    views: 19800,
    likeCount: 1640,
  },
  {
    title: 'Can You Create a Wikipedia Article About Yourself? 💡',
    description: 'Key rules about notability and self-articles explained simply in a vertical reel with crisp commentary.',
    category: 'Education',
    tags: ['knowledge', 'tech', 'facts', 'didyouknow', 'shorts'],
    videoFile: {
      url: 'https://res.cloudinary.com/wbdposuq/video/upload/v1794643064/streamvibe/shorts/sen67m3xxh002g7gzq97.mp4',
      publicId: 'streamvibe/shorts/sen67m3xxh002g7gzq97',
      duration: 36.269,
      format: 'mp4',
    },
    thumbnail: {
      url: 'https://res.cloudinary.com/wbdposuq/video/upload/v1794643064/streamvibe/shorts/sen67m3xxh002g7gzq97.jpg',
      publicId: 'streamvibe/shorts/sen67m3xxh002g7gzq97_thumb',
    },
    creatorUsername: 'mrwhosetheboss',
    fallbackUsername: 'mrbeast',
    views: 34100,
    likeCount: 2890,
  },
  {
    title: 'Sunset Street Skating & Urban Flow 🛹✨',
    description: 'Catching the golden hour vibes gliding smoothly down city avenues with ambient skate roll and music.',
    category: 'Sports',
    tags: ['skateboarding', 'sports', 'urban', 'flow', 'shorts'],
    videoFile: {
      url: 'https://res.cloudinary.com/wbdposuq/video/upload/v1794643165/streamvibe/shorts/yhcdqpfnk4kcjcxiugtw.mp4',
      publicId: 'streamvibe/shorts/yhcdqpfnk4kcjcxiugtw',
      duration: 14.348,
      format: 'mp4',
    },
    thumbnail: {
      url: 'https://res.cloudinary.com/wbdposuq/video/upload/v1794643165/streamvibe/shorts/yhcdqpfnk4kcjcxiugtw.jpg',
      publicId: 'streamvibe/shorts/yhcdqpfnk4kcjcxiugtw_thumb',
    },
    creatorUsername: 'vjsiddhuvlogs',
    fallbackUsername: 'speeduniverse',
    views: 22400,
    likeCount: 1870,
  },
  {
    title: 'Vintage Giant Victorian Steam Engine in Motion ⚙️💨',
    description: 'The monumental engineering and rhythmic mechanical heartbeat of the Victorian Crossness beam engine.',
    category: 'Tech',
    tags: ['engineering', 'steampunk', 'machinery', 'tech', 'shorts'],
    videoFile: {
      url: 'https://res.cloudinary.com/wbdposuq/video/upload/v1794714879/streamvibe/shorts/u9jyfv1rfrizo8bt6gxs.mp4',
      publicId: 'streamvibe/shorts/u9jyfv1rfrizo8bt6gxs',
      duration: 6.294,
      format: 'mp4',
    },
    thumbnail: {
      url: 'https://res.cloudinary.com/wbdposuq/video/upload/v1794714879/streamvibe/shorts/u9jyfv1rfrizo8bt6gxs.jpg',
      publicId: 'streamvibe/shorts/u9jyfv1rfrizo8bt6gxs_thumb',
    },
    creatorUsername: 'mrwhosetheboss',
    fallbackUsername: 'mrbeast',
    views: 16700,
    likeCount: 1320,
  },
  {
    title: 'Creative Animated Reel: Colorful Camp Camp Moments 🎨✨',
    description: 'Hilarious short-form animation sequence with full voice acting, lively sound effects, and vibrant pacing.',
    category: 'Entertainment',
    tags: ['animation', 'comedy', 'entertainment', 'cartoons', 'shorts'],
    videoFile: {
      url: 'https://res.cloudinary.com/wbdposuq/video/upload/v1794714941/streamvibe/shorts/bga9rjhemx4pwmzmnwcl.mp4',
      publicId: 'streamvibe/shorts/bga9rjhemx4pwmzmnwcl',
      duration: 32.141,
      format: 'mp4',
    },
    thumbnail: {
      url: 'https://res.cloudinary.com/wbdposuq/video/upload/v1794714941/streamvibe/shorts/bga9rjhemx4pwmzmnwcl.jpg',
      publicId: 'streamvibe/shorts/bga9rjhemx4pwmzmnwcl_thumb',
    },
    creatorUsername: 'balaji_18',
    fallbackUsername: 'mrbeast',
    views: 41200,
    likeCount: 3650,
  },
];

async function run() {
  const uri = normalizeMongoUri(process.env.MONGODB_URI);
  await mongoose.connect(uri, { dbName: 'youtube_clone' });
  console.log('Connected to MongoDB');

  const usersCollection = mongoose.connection.db.collection('users');
  const videosCollection = mongoose.connection.db.collection('videos');

  // Pre-load users
  const userMap = {};
  const allUsers = await usersCollection.find({}).toArray();
  allUsers.forEach((u) => {
    userMap[u.username.toLowerCase()] = u._id;
  });

  const defaultOwnerId = allUsers[0]?._id;
  console.log(`Loaded ${allUsers.length} users. Default owner: ${defaultOwnerId}`);

  let insertedCount = 0;
  for (const short of shortsData) {
    const ownerId =
      userMap[short.creatorUsername.toLowerCase()] ||
      userMap[short.fallbackUsername.toLowerCase()] ||
      defaultOwnerId;

    // Check if a short with this videoFile.url already exists
    const exists = await videosCollection.findOne({
      'videoFile.url': short.videoFile.url,
    });

    if (exists) {
      console.log(`Short already exists: "${short.title}" (ID: ${exists._id})`);
      continue;
    }

    const doc = {
      title: short.title,
      description: short.description,
      videoFile: short.videoFile,
      thumbnail: short.thumbnail,
      source: 'cloudinary',
      sourceType: 'cloudinary',
      owner: ownerId,
      category: short.category,
      tags: short.tags,
      type: 'short',
      views: short.views,
      likeCount: short.likeCount,
      dislikeCount: 0,
      commentCount: 0,
      visibility: 'public',
      isPublished: true,
      status: 'ready',
      chapters: [],
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    const res = await videosCollection.insertOne(doc);
    console.log(`✅ Inserted short: "${short.title}" -> ID: ${res.insertedId}`);
    insertedCount++;
  }

  const totalShorts = await videosCollection.countDocuments({ type: 'short' });
  console.log(`\n======================================================`);
  console.log(`Total Shorts in database now: ${totalShorts}`);
  console.log(`New shorts inserted: ${insertedCount}`);
  console.log(`======================================================\n`);

  await mongoose.disconnect();
}

run().catch(console.error);
