import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';
const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, '../../.env') });

import dns from 'dns';
try {
  dns.setServers(['8.8.8.8', '1.1.1.1']);
} catch {}

import mongoose from 'mongoose';
import { normalizeMongoUri } from '../config/db.js';
import Video from '../models/Video.model.js';
import User from '../models/User.model.js';

const SAMPLE_VIDEOS = [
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
    videoUrl: 'https://www.youtube.com/watch?v=pAnGwRiQ4-4',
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
    videoUrl: 'https://www.youtube.com/watch?v=nQdXp6HKKik',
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
    videoUrl: 'https://www.youtube.com/watch?v=s6hyMnMW-hc',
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
    videoUrl: 'https://www.youtube.com/watch?v=mAU2o3xYh0k',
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
    videoUrl: 'https://www.youtube.com/watch?v=bIr9h7jtXXk',
    daysAgo: 5,
  },
];

  // Seed YouTube videos if none exist
  const existingYtCount = await Video.countDocuments({ source: 'youtube' });
  if (existingYtCount === 0) {
    console.log(`Seeding ${SAMPLE_VIDEOS.length} YouTube videos with IFrame Player metadata...`);
    const ytDocs = SAMPLE_VIDEOS.map((item) => {
      const createdAt = new Date(Date.now() - item.daysAgo * 24 * 60 * 60 * 1000);
      return {
        title: item.title,
        description: item.description,
        source: 'youtube',
        sourceType: 'youtube',
        youtubeVideoId: item.youtubeVideoId,
        videoFile: {
          url: item.videoUrl,
          publicId: `youtube_${item.youtubeVideoId}`,
          duration: item.duration,
          format: 'youtube',
        },
        thumbnail: {
          url: item.thumbnailUrl,
          publicId: `yt_thumb_${item.youtubeVideoId}`,
        },
        owner: creator._id,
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
    });

    await Video.insertMany(ytDocs);
    await User.findByIdAndUpdate(creator._id, { $inc: { videoCount: SAMPLE_VIDEOS.length } });
    console.log(`✅ Successfully seeded ${SAMPLE_VIDEOS.length} YouTube Videos!`);
  } else {
    console.log(`Database already has ${existingYtCount} YouTube videos.`);
  }

  await mongoose.connection.close();
}

seed().catch((err) => {
  console.error('Seeding error:', err);
  process.exit(1);
});
