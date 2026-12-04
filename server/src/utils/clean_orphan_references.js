import mongoose from 'mongoose';
import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, '../../.env') });

import { normalizeMongoUri } from '../config/db.js';

async function cleanOrphanReferences() {
  console.log('Connecting to MongoDB Atlas...');
  const uri = normalizeMongoUri(process.env.MONGODB_URI);
  await mongoose.connect(uri, { dbName: 'youtube_clone' });

  // 1. Get all valid, existing video IDs
  const validVideos = await mongoose.connection.collection('videos').find({}, { projection: { _id: 1 } }).toArray();
  const validVideoIds = validVideos.map((v) => v._id);
  const validVideoIdSet = new Set(validVideos.map((v) => v._id.toString()));

  console.log(`Found ${validVideoIds.length} valid videos in database.`);

  // 2. Clean up orphan comments (comments on videos that no longer exist)
  const commentDeleteResult = await mongoose.connection.collection('comments').deleteMany({
    video: { $nin: validVideoIds },
  });
  console.log(`Cleaned up ${commentDeleteResult.deletedCount} orphan comments pointing to deleted demo videos.`);

  // 3. Clean up orphan likes (likes on videos that no longer exist)
  const likeDeleteResult = await mongoose.connection.collection('likes').deleteMany({
    likeableType: 'video',
    likeable: { $nin: validVideoIds },
  });
  console.log(`Cleaned up ${likeDeleteResult.deletedCount} orphan likes on deleted demo videos.`);

  // 4. Clean up playlists: pull deleted video IDs from all playlists
  const playlists = await mongoose.connection.collection('playlists').find({}).toArray();
  let playlistsUpdated = 0;
  for (const pl of playlists) {
    const origLength = pl.videos?.length || 0;
    const filteredVideos = (pl.videos || []).filter((vId) => validVideoIdSet.has(vId.toString()));
    if (filteredVideos.length < origLength) {
      await mongoose.connection.collection('playlists').updateOne(
        { _id: pl._id },
        { $set: { videos: filteredVideos } }
      );
      playlistsUpdated++;
    }
  }
  console.log(`Updated ${playlistsUpdated} playlists to remove references to deleted demo videos.`);

  // 5. Clean up users: pull deleted video IDs from watchHistory
  const userResult = await mongoose.connection.collection('users').updateMany(
    { watchHistory: { $exists: true, $not: { $size: 0 } } },
    { $pull: { watchHistory: { $nin: validVideoIds } } }
  );
  console.log(`Cleaned watchHistory in ${userResult.modifiedCount} user accounts.`);

  await mongoose.disconnect();
  console.log('✅ Orphan references cleanup completed successfully!');
}

cleanOrphanReferences().catch((err) => {
  console.error('Cleanup failed:', err);
  process.exit(1);
});
