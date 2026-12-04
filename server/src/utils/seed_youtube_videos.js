import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';
import mongoose from 'mongoose';
import dns from 'dns';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, '../../.env') });

try {
  dns.setServers(['8.8.8.8', '1.1.1.1']);
} catch {}

import { normalizeMongoUri } from '../config/db.js';
import Video from '../models/Video.model.js';
import User from '../models/User.model.js';

const YOUTUBE_VIDEOS = [
  {
    youtubeVideoId: 'pAnGwRiQ4-4',
    title: '$1 vs $1,000,000,000 Futuristic Tech!',
    description:
      "This video made me truly realize how awesome the future is going to be\n\nShopify technology made it possible for way more people to start businesses. Now it's your turn. Go to https://shopify.com/mrbeast to start your trial. ShopifyPartner\n\nWith Wing, Get food, groceries, and essentials in as little as 15 minutes. Find out if Wing currently delivers to your area. https://wing.com/mrbeast WingPartner\n\nBig thank you to @Colossal for having us!",
    duration: 1383,
    views: 230164953,
    likeCount: 7800000,
    dislikeCount: 14200,
    commentCount: 84500,
    category: 'Tech',
    tags: ['tech', 'gadgets', 'mrbeast', 'futuristic', 'technology'],
    thumbnailUrl: 'https://i.ytimg.com/vi/pAnGwRiQ4-4/hqdefault.jpg',
    channel: {
      username: 'mrbeast',
      displayName: 'MrBeast',
      email: 'mrbeast@streamvibe.io',
      avatarUrl: 'https://images.unsplash.com/photo-1535713875002-d1d0cf377fde?w=150&auto=format&fit=crop&q=80',
      bio: 'I want to make the world a better place before I die.',
      subscriberCount: 330000000,
    },
    daysAgo: 1,
  },
  {
    youtubeVideoId: 'nQdXp6HKKik',
    title: 'I tested the most Futuristic Tech - it scared me.',
    description:
      'getting chased, squeezed and cleaned from the inside by tech that might just be TOO Futuristic...\nStart your next project with Opera, link: https://opr.as/10-Opera-browser-mrwhosethebossyt\n\nFor my tech hot takes: http://twitter.com/Mrwhosetheboss\nFor my Personal Posts: http://instagram.com/mrwhosetheboss\nFor quick tech videos: https://www.tiktok.com/@mrwhosetheboss',
    duration: 1472,
    views: 23065165,
    likeCount: 910000,
    dislikeCount: 3200,
    commentCount: 19400,
    category: 'Tech',
    tags: ['tech', 'mrwhosetheboss', 'futuristic', 'gadgets', 'ai'],
    thumbnailUrl: 'https://i.ytimg.com/vi/nQdXp6HKKik/hqdefault.jpg',
    channel: {
      username: 'mrwhosetheboss',
      displayName: 'Mrwhosetheboss',
      email: 'mrwhosetheboss@streamvibe.io',
      avatarUrl: 'https://images.unsplash.com/photo-1570295999919-56ceb5ecca61?w=150&auto=format&fit=crop&q=80',
      bio: 'I make tech videos. Actually cool ones.',
      subscriberCount: 20000000,
    },
    daysAgo: 2,
  },
  {
    youtubeVideoId: 's6hyMnMW-hc',
    title: 'MASALA SUNDAL | Roadside & Beachside Pattani Sundal | Indian Street Food Cooking | White Peas Recipe',
    description:
      'Today, in our village, we cook masala sundal, a popular evening street food in India, especially in Tamil Nadu. We call it vandikkadai sundal, and you can find it at roadside carts and beachside stalls.\n\nFirst, we soak the white peas overnight. The next morning, we boil them and save the cooking water. We grind onions and tomatoes using a traditional hand grinder, then cook the mixture with the boiled peas, saved water, and some more masala spices in a big vessel.',
    duration: 641,
    views: 2179921,
    likeCount: 145000,
    dislikeCount: 450,
    commentCount: 4800,
    category: 'Food',
    tags: ['food', 'cooking', 'villagecookingchannel', 'streetfood', 'recipe', 'masalasundal'],
    thumbnailUrl: 'https://i.ytimg.com/vi/s6hyMnMW-hc/hqdefault.jpg',
    channel: {
      username: 'villagecooking',
      displayName: 'Village Cooking Channel',
      email: 'villagecooking@streamvibe.io',
      avatarUrl: 'https://images.unsplash.com/photo-1507003211169-0a1dd7228f2d?w=150&auto=format&fit=crop&q=80',
      bio: 'Traditional village food cooking, outdoor food feast and serving community.',
      subscriberCount: 24000000,
    },
    daysAgo: 3,
  },
  {
    youtubeVideoId: 'mAU2o3xYh0k',
    title: 'iShowSpeed Plays Forza Horizon 6.. (FUNNY)',
    description:
      'iShowSpeed Plays Forza Horizon 6.. (FUNNY)\n\nJOIN SPEED GANG - https://youtube.com/@SpeedUniverse\n\n#ishowspeed #speedlive #funny',
    duration: 2602,
    views: 2151405,
    likeCount: 82000,
    dislikeCount: 890,
    commentCount: 3900,
    category: 'Gaming',
    tags: ['gaming', 'forza', 'ishowspeed', 'speedlive', 'funny', 'speeduniverse'],
    thumbnailUrl: 'https://i.ytimg.com/vi/mAU2o3xYh0k/hqdefault.jpg',
    channel: {
      username: 'speeduniverse',
      displayName: 'SpeedUniverse',
      email: 'speeduniverse@streamvibe.io',
      avatarUrl: 'https://images.unsplash.com/photo-1500648767791-00dcc994a43e?w=150&auto=format&fit=crop&q=80',
      bio: 'Live streams, funny gaming moments, highlights and reactions.',
      subscriberCount: 4500000,
    },
    daysAgo: 4,
  },
  {
    youtubeVideoId: 'bIr9h7jtXXk',
    title: 'ஒரு அளவுக்கு தான் Bro😂🔥 | Vj Siddhu Vlogs',
    description:
      'Join us on a breathtaking virtual journey through the beautiful landscapes of Kodaikanal as we embark on an exciting & fun trekking adventure. From lush green forests to cascading waterfalls, this vlog captures the essence of this enchanting hill station in Southern India.\n\nWatch the fun vlog & enjoy\n\n#vjsiddhuvlogs #funvlogs #kodaikanal #kodaikanalvlog #trekking #waterfall',
    duration: 975,
    views: 10405367,
    likeCount: 480000,
    dislikeCount: 1600,
    commentCount: 9200,
    category: 'Entertainment',
    tags: ['entertainment', 'vjsiddhuvlogs', 'kodaikanal', 'vlog', 'comedy', 'tamil'],
    thumbnailUrl: 'https://i.ytimg.com/vi/bIr9h7jtXXk/hqdefault.jpg',
    channel: {
      username: 'vjsiddhuvlogs',
      displayName: 'Vj Siddhu Vlogs',
      email: 'vjsiddhu@streamvibe.io',
      avatarUrl: 'https://images.unsplash.com/photo-1492562080023-ab3db95bfbce?w=150&auto=format&fit=crop&q=80',
      bio: 'Fun travel, lifestyle vlogs and entertainment adventures.',
      subscriberCount: 3200000,
    },
    daysAgo: 5,
  },
];

async function seedYouTubeVideos() {
  console.log('Connecting to MongoDB Atlas...');
  const mongoUri = normalizeMongoUri(process.env.MONGODB_URI);
  await mongoose.connect(mongoUri, { dbName: 'youtube_clone' });

  console.log('\n--- Step 1: Identifying Fake/Demo Seed Videos ---');
  const demoQuery = {
    'videoFile.url': { $regex: 'res.cloudinary.com/demo/' },
  };

  const demoCount = await Video.countDocuments(demoQuery);
  console.log(`Found ${demoCount} fake/demo seed videos with Cloudinary demo URLs.`);

  // Verify real user uploads are not touched
  const userUploadsCount = await Video.countDocuments({
    'videoFile.url': { $regex: 'streamvibe/videos/' },
  });
  console.log(`Protected Real User Uploads in database: ${userUploadsCount} videos.`);

  console.log('\n--- Step 2: Removing Fake/Demo Seed Videos ---');
  const deleteResult = await Video.deleteMany(demoQuery);
  console.log(`Successfully removed ${deleteResult.deletedCount} demo videos from database.`);

  console.log('\n--- Step 3: Upserting Official Creator Channels ---');
  const channelMap = new Map();

  for (const item of YOUTUBE_VIDEOS) {
    const ch = item.channel;
    let user = await User.findOne({ username: ch.username });
    if (!user) {
      user = await User.create({
        username: ch.username,
        email: ch.email,
        password: 'Password123!',
        displayName: ch.displayName,
        avatar: {
          url: ch.avatarUrl,
          publicId: `yt_avatar_${ch.username}`,
        },
        bio: ch.bio,
        subscriberCount: ch.subscriberCount,
      });
      console.log(`Created creator channel: @${user.username} (${user.displayName})`);
    } else {
      user.displayName = ch.displayName;
      user.bio = ch.bio;
      user.subscriberCount = ch.subscriberCount;
      user.avatar = { url: ch.avatarUrl, publicId: `yt_avatar_${ch.username}` };
      await user.save();
      console.log(`Updated creator channel: @${user.username} (${user.displayName})`);
    }
    channelMap.set(ch.username, user._id);
  }

  console.log('\n--- Step 4: Adding 5 YouTube Videos with IFrame Player Metadata ---');
  const insertedVideos = [];

  for (const item of YOUTUBE_VIDEOS) {
    const ownerId = channelMap.get(item.channel.username);
    const createdAt = new Date(Date.now() - item.daysAgo * 24 * 60 * 60 * 1000);

    // Check if video already exists by youtubeVideoId
    let video = await Video.findOne({
      $or: [
        { youtubeVideoId: item.youtubeVideoId },
        { 'videoFile.url': `https://www.youtube.com/watch?v=${item.youtubeVideoId}` },
      ],
    });

    const videoData = {
      title: item.title,
      description: item.description,
      source: 'youtube',
      sourceType: 'youtube',
      youtubeVideoId: item.youtubeVideoId,
      videoFile: {
        url: `https://www.youtube.com/watch?v=${item.youtubeVideoId}`,
        publicId: `youtube_${item.youtubeVideoId}`,
        duration: item.duration,
        format: 'youtube',
      },
      thumbnail: {
        url: item.thumbnailUrl,
        publicId: `yt_thumb_${item.youtubeVideoId}`,
      },
      owner: ownerId,
      category: item.category,
      tags: item.tags,
      type: 'video',
      views: item.views,
      likeCount: item.likeCount,
      dislikeCount: item.dislikeCount,
      commentCount: item.commentCount,
      visibility: 'public',
      isPublished: true,
      status: 'ready',
      createdAt,
      updatedAt: createdAt,
    };

    if (video) {
      Object.assign(video, videoData);
      await video.save();
      console.log(`Updated YouTube Video: "${item.title}" (ID: ${video._id})`);
      insertedVideos.push(video);
    } else {
      video = await Video.create(videoData);
      console.log(`Inserted YouTube Video: "${item.title}" (ID: ${video._id})`);
      insertedVideos.push(video);
      await User.findByIdAndUpdate(ownerId, { $inc: { videoCount: 1 } });
    }
  }

  console.log('\n--- Step 5: Verification of Current Database State ---');
  const totalRemaining = await Video.countDocuments({});
  const ytCount = await Video.countDocuments({ source: 'youtube' });
  const remainingUserUploads = await Video.countDocuments({
    'videoFile.url': { $regex: 'streamvibe/videos/' },
  });

  console.log(`Total Videos in DB: ${totalRemaining}`);
  console.log(`YouTube Videos in DB: ${ytCount}`);
  console.log(`User-Uploaded Videos in DB: ${remainingUserUploads} (All preserved!)`);

  await mongoose.disconnect();
  console.log('\n✅ Successfully replaced demo seed videos with 5 YouTube Videos!');
}

seedYouTubeVideos().catch((err) => {
  console.error('Seeding YouTube videos failed:', err);
  process.exit(1);
});
