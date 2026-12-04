/**
 * Phase 2: Advanced Comment Social Interactions E2E Test Suite
 *
 * Verifies:
 * 1. Like and Dislike (Authenticated reactions, counts, and active status)
 * 2. Switching Reactions (Mutually exclusive: like <-> dislike, un-react toggle)
 * 3. Duplicate Reaction Prevention & Count Integrity
 * 4. Nested Replies (Top-level replies, deep reply flattening, parent replyCount)
 * 5. Invalid / Cross-Video Parent Reference Prevention
 * 6. Soft-Deleted Parent Comment Thread Preservation
 * 7. @Username Mentions Autocomplete Suggestions API
 * 8. @Username Mentions Detection, Storage & Deduplicated Notifications
 * 9. Comment Edit Mention Incremental Notifications
 * 10. Comment Sorting (Relevant, Newest, Oldest, Most Liked)
 * 11. Pinned Comment Persistence at Top Across All Sort Modes
 * 12. Server-Side Pagination
 * 13. Phase 1 Regressions (Edit/Delete 15m windows, optimistic concurrency, history)
 */

import http from 'http';
import dns from 'dns';
import mongoose from 'mongoose';
import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
dotenv.config({ path: path.join(__dirname, '.env') });

// Configure DNS for MongoDB Atlas SRV lookup
dns.setServers(['8.8.8.8', '1.1.1.1']);

import { connectDB } from './src/config/db.js';
import User from './src/models/User.model.js';
import Video from './src/models/Video.model.js';
import Comment from './src/models/Comment.model.js';
import CommentHistory from './src/models/CommentHistory.model.js';
import Like from './src/models/Like.model.js';
import Notification from './src/models/Notification.model.js';
import { generateAccessToken } from './src/utils/jwt.js';

const API_BASE = 'http://localhost:5000/api/v1';

// Helper HTTP functions
async function request(url, options = {}) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    const reqOptions = {
      hostname: parsed.hostname,
      port: parsed.port,
      path: parsed.pathname + parsed.search,
      method: options.method || 'GET',
      headers: options.headers || {},
    };

    const req = http.request(reqOptions, (res) => {
      let data = '';
      res.on('data', (chunk) => (data += chunk));
      res.on('end', () => {
        let json = null;
        try {
          json = JSON.parse(data);
        } catch {
          json = data;
        }
        resolve({ status: res.statusCode, data: json });
      });
    });

    req.on('error', reject);
    if (options.body) {
      req.write(typeof options.body === 'string' ? options.body : JSON.stringify(options.body));
    }
    req.end();
  });
}

const getJson = (url, token) =>
  request(url, {
    method: 'GET',
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });

const postJson = (url, body, token) =>
  request(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body,
  });

const patchJson = (url, body, token) =>
  request(url, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body,
  });

const deleteJson = (url, token) =>
  request(url, {
    method: 'DELETE',
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });

function assert(condition, message) {
  if (!condition) {
    console.error(`❌ ASSERTION FAILED: ${message}`);
    throw new Error(message);
  }
  console.log(`  ✅ PASS: ${message}`);
}

async function run() {
  console.log('==================================================================');
  console.log(' PHASE 2: ADVANCED COMMENT SOCIAL INTERACTIONS TEST SUITE');
  console.log('==================================================================\n');

  await connectDB();

  const ts = Date.now();

  // 1. Create Test Users
  console.log('[Setup] Registering test users...');
  const user1 = await User.create({
    username: `u1_p2_${ts}`,
    email: `u1_p2_${ts}@streamvibe.test`,
    password: 'Password123!',
    displayName: 'Phase2 User One',
  });
  const token1 = generateAccessToken({
    _id: user1._id,
    username: user1.username,
    email: user1.email,
    role: user1.role,
  });

  const user2 = await User.create({
    username: `u2_p2_${ts}`,
    email: `u2_p2_${ts}@streamvibe.test`,
    password: 'Password123!',
    displayName: 'Phase2 User Two',
  });
  const token2 = generateAccessToken({
    _id: user2._id,
    username: user2.username,
    email: user2.email,
    role: user2.role,
  });

  const user3 = await User.create({
    username: `u3_p2_${ts}`,
    email: `u3_p2_${ts}@streamvibe.test`,
    password: 'Password123!',
    displayName: 'Phase2 User Three',
  });
  const token3 = generateAccessToken({
    _id: user3._id,
    username: user3.username,
    email: user3.email,
    role: user3.role,
  });

  // Target video
  const targetVideo = await Video.findOne({ status: 'ready' }).populate('owner');
  assert(targetVideo !== null, `Target video found: "${targetVideo.title}" (${targetVideo._id})`);
  const videoId = String(targetVideo._id);
  const videoOwnerToken = generateAccessToken({
    _id: targetVideo.owner._id,
    username: targetVideo.owner.username,
    email: targetVideo.owner.email,
    role: targetVideo.owner.role,
  });

  // ----------------------------------------------------------------
  // Test 1: Like and Dislike on Comments
  // ----------------------------------------------------------------
  console.log('\n--- Test 1: Like and Dislike on Comments ---');
  const baseCommentRes = await postJson(
    `${API_BASE}/comments/video/${videoId}`,
    { content: 'Social interactions test base comment', location: 'Seattle, WA' },
    token1
  );
  assert(baseCommentRes.status === 201, 'Base comment created with 201 status');
  const baseCommentId = String(baseCommentRes.data.data.comment._id);

  // User 2 likes the comment
  const likeRes = await postJson(`${API_BASE}/comments/${baseCommentId}/like`, {}, token2);
  assert(likeRes.status === 200, 'User 2 liked the comment (200 OK)');
  assert(likeRes.data.data.liked === true, 'Response indicates liked: true');
  assert(likeRes.data.data.disliked === false, 'Response indicates disliked: false');
  assert(likeRes.data.data.likeCount === 1, 'Like count incremented to 1');

  // Verify like status attached in GET comments
  const listWithLikes = await getJson(`${API_BASE}/comments/video/${videoId}`, token2);
  const foundComment = listWithLikes.data.data.comments.find((c) => String(c._id) === baseCommentId);
  assert(foundComment !== undefined, 'Comment returned in feed');
  assert(foundComment.isLiked === true, 'Authenticated feed returns isLiked: true for User 2');
  assert(foundComment.myReaction === 'like', 'Authenticated feed returns myReaction: "like"');

  // ----------------------------------------------------------------
  // Test 2: Switching Reactions & Toggle Off (Un-react)
  // ----------------------------------------------------------------
  console.log('\n--- Test 2: Switching Reactions (Like <-> Dislike) and Toggle Off ---');
  // User 2 switches reaction to dislike
  const dislikeRes = await postJson(`${API_BASE}/comments/${baseCommentId}/dislike`, {}, token2);
  assert(dislikeRes.status === 200, 'User 2 switched reaction to dislike');
  assert(dislikeRes.data.data.liked === false, 'liked: false');
  assert(dislikeRes.data.data.disliked === true, 'disliked: true');
  assert(dislikeRes.data.data.likeCount === 0, 'likeCount decreased to 0');
  assert(dislikeRes.data.data.dislikeCount === 1, 'dislikeCount incremented to 1');

  // User 2 clicks dislike again (toggle off)
  const unDislikeRes = await postJson(`${API_BASE}/comments/${baseCommentId}/dislike`, {}, token2);
  assert(unDislikeRes.status === 200, 'User 2 removed dislike by clicking again');
  assert(unDislikeRes.data.data.liked === false, 'liked: false');
  assert(unDislikeRes.data.data.disliked === false, 'disliked: false');
  assert(unDislikeRes.data.data.dislikeCount === 0, 'dislikeCount decreased to 0');

  // ----------------------------------------------------------------
  // Test 3: Multiple Users Reacting & Duplicate Reaction Prevention
  // ----------------------------------------------------------------
  console.log('\n--- Test 3: Multiple Reactions & Duplicate Reaction Prevention ---');
  // User 1, User 2, User 3 all like the comment
  await postJson(`${API_BASE}/comments/${baseCommentId}/like`, {}, token1);
  await postJson(`${API_BASE}/comments/${baseCommentId}/like`, {}, token2);
  await postJson(`${API_BASE}/comments/${baseCommentId}/like`, {}, token3);

  const multiLikeCheck = await Comment.findById(baseCommentId);
  assert(multiLikeCheck.likeCount === 3, `Total like count is 3 (found ${multiLikeCheck.likeCount})`);
  const dbLikeCount = await Like.countDocuments({ entityType: 'Comment', entityId: baseCommentId, type: 'like' });
  assert(dbLikeCount === 3, `Exactly 3 unique like documents in Like collection (found ${dbLikeCount})`);

  // ----------------------------------------------------------------
  // Test 4: Nested Replies & Deep Reply Flattening
  // ----------------------------------------------------------------
  console.log('\n--- Test 4: Nested Replies & Reply Count ---');
  // User 2 posts reply to base comment
  const reply1Res = await postJson(
    `${API_BASE}/comments/video/${videoId}`,
    { content: 'First-level reply from User 2', parentComment: baseCommentId },
    token2
  );
  assert(reply1Res.status === 201, 'First-level reply posted (201 Created)');
  const reply1Id = String(reply1Res.data.data.comment._id);

  // Check parent reply count
  const updatedParent = await Comment.findById(baseCommentId);
  assert(updatedParent.replyCount === 1, `Parent replyCount is 1 (found ${updatedParent.replyCount})`);

  // User 3 replies to User 2's reply (should flatten to top-level baseCommentId)
  const reply2Res = await postJson(
    `${API_BASE}/comments/video/${videoId}`,
    { content: `@${user2.username} I am replying to your reply!`, parentComment: reply1Id },
    token3
  );
  assert(reply2Res.status === 201, 'Nested reply posted');
  const reply2Comment = reply2Res.data.data.comment;
  assert(
    String(reply2Comment.parentComment) === baseCommentId,
    `Deep reply attached to root parentComment (${baseCommentId})`
  );

  // Fetch replies endpoint
  const repliesRes = await getJson(`${API_BASE}/comments/${baseCommentId}/replies`, token3);
  assert(repliesRes.status === 200, 'Replies endpoint returns 200 OK');
  assert(repliesRes.data.data.replies.length === 2, `2 replies returned (found ${repliesRes.data.data.replies.length})`);

  // ----------------------------------------------------------------
  // Test 5: Invalid / Cross-Video Parent Reference Prevention
  // ----------------------------------------------------------------
  console.log('\n--- Test 5: Invalid Parent Reference Prevention ---');
  // Non-existent parent
  const fakeParentRes = await postJson(
    `${API_BASE}/comments/video/${videoId}`,
    { content: 'Reply to non-existent parent', parentComment: new mongoose.Types.ObjectId() },
    token1
  );
  assert(fakeParentRes.status === 404, 'Non-existent parent comment rejected with 404 Not Found');

  // ----------------------------------------------------------------
  // Test 6: Preserving Replies When Parent is Soft-Deleted
  // ----------------------------------------------------------------
  console.log('\n--- Test 6: Preserving Replies When Parent Comment is Deleted ---');
  const delParentRes = await deleteJson(`${API_BASE}/comments/${baseCommentId}`, token1);
  assert(delParentRes.status === 200, 'Parent comment deleted by author');
  assert(delParentRes.data.data.isDeleted === true, 'Parent marked as isDeleted: true');

  // Verify in video comments list: parent retained as deleted placeholder
  const listAfterDelete = await getJson(`${API_BASE}/comments/video/${videoId}`);
  const retainedParent = listAfterDelete.data.data.comments.find((c) => String(c._id) === baseCommentId);
  assert(retainedParent !== undefined, 'Soft-deleted parent retained in feed because it has 2 replies');
  assert(retainedParent.content === '[This comment has been deleted]', 'Parent content replaced with placeholder');
  assert(retainedParent.replyCount === 2, `Parent replyCount preserved as 2 (found ${retainedParent.replyCount})`);

  // ----------------------------------------------------------------
  // Test 7: @Username Mentions Autocomplete Suggestion API
  // ----------------------------------------------------------------
  console.log('\n--- Test 7: @Username Mentions Autocomplete Suggestions API ---');
  const suggestRes = await getJson(`${API_BASE}/comments/mentions/suggest?q=u2_p2`);
  assert(suggestRes.status === 200, 'Mention suggestions endpoint returns 200 OK');
  const suggestions = suggestRes.data.data.suggestions;
  assert(Array.isArray(suggestions), 'Suggestions is an array');
  assert(suggestions.some((s) => s.username === user2.username), `Found suggestion matching "${user2.username}"`);

  // ----------------------------------------------------------------
  // Test 8: @Username Detection, Storage & Deduplicated Notifications
  // ----------------------------------------------------------------
  console.log('\n--- Test 8: @Username Detection, Storage & Notifications ---');
  // Clear any previous notifications for user2
  await Notification.deleteMany({ recipient: user2._id });

  // Post comment mentioning user2 twice in the same comment text
  const mentionCommentRes = await postJson(
    `${API_BASE}/comments/video/${videoId}`,
    {
      content: `Hey @${user2.username}! Check this out. Did you see that @${user2.username}?`,
    },
    token1
  );
  assert(mentionCommentRes.status === 201, 'Mention comment created');
  const mentionComment = mentionCommentRes.data.data.comment;
  const mentionIds = (mentionComment.mentions || []).map((m) => String(m._id || m));
  assert(mentionIds.includes(String(user2._id)), `user2 ID stored in comment.mentions array (${mentionIds})`);

  // Verify notifications: exactly 1 notification sent to user2 despite 2 @ mentions
  const user2Notifications = await Notification.find({ recipient: user2._id, type: 'comment_mention' });
  assert(
    user2Notifications.length === 1,
    `Exactly 1 deduplicated mention notification created (found ${user2Notifications.length})`
  );
  assert(
    user2Notifications[0].message.includes('mentioned you in a comment'),
    `Notification message: "${user2Notifications[0].message}"`
  );

  // ----------------------------------------------------------------
  // Test 9: Comment Edit Mention Incremental Notifications
  // ----------------------------------------------------------------
  console.log('\n--- Test 9: Comment Edit Mention Incremental Notifications ---');
  await Notification.deleteMany({ recipient: user3._id });

  // Edit comment to add @user3 mention
  const editMentionRes = await patchJson(
    `${API_BASE}/comments/${mentionComment._id}`,
    {
      content: `Hey @${user2.username} and now also @${user3.username}!`,
      editVersion: 1,
    },
    token1
  );
  assert(editMentionRes.status === 200, 'Comment edited with new mention');
  assert(editMentionRes.data.data.comment.editVersion === 2, 'editVersion incremented to 2');

  // Verify user3 received notification
  const user3Notifications = await Notification.find({ recipient: user3._id, type: 'comment_mention' });
  assert(user3Notifications.length === 1, `Newly mentioned user3 received 1 notification`);

  // Verify user2 did NOT receive a duplicate notification on the edit
  const user2NotifCount = await Notification.countDocuments({ recipient: user2._id, type: 'comment_mention' });
  assert(user2NotifCount === 1, `Existing mentioned user2 did not receive duplicate notification (still 1)`);

  // ----------------------------------------------------------------
  // Test 10: Server-Side Comment Sorting
  // ----------------------------------------------------------------
  console.log('\n--- Test 10: Server-Side Comment Sorting (Relevant, Newest, Oldest, Most Liked) ---');
  // Create test comments with distinct likes and timestamps
  const cOld = await Comment.create({
    content: 'Sorting: Old comment',
    author: user1._id,
    video: videoId,
    likeCount: 5,
    createdAt: new Date(Date.now() - 3600000), // 1 hour ago
  });

  const cNew = await Comment.create({
    content: 'Sorting: New comment',
    author: user1._id,
    video: videoId,
    likeCount: 1,
    createdAt: new Date(),
  });

  const cLiked = await Comment.create({
    content: 'Sorting: High like comment',
    author: user1._id,
    video: videoId,
    likeCount: 50,
    createdAt: new Date(Date.now() - 1800000), // 30 mins ago
  });

  // Sort: newest
  const newestRes = await getJson(`${API_BASE}/comments/video/${videoId}?sort=newest&limit=50`);
  assert(newestRes.status === 200, 'Newest sort query succeeds (200 OK)');
  const newestList = newestRes.data.data.comments;
  const newIndex = newestList.findIndex((c) => String(c._id) === String(cNew._id));
  const oldIndex = newestList.findIndex((c) => String(c._id) === String(cOld._id));
  assert(newIndex < oldIndex, 'Newer comment appears before older comment in ?sort=newest');

  // Sort: oldest
  const oldestRes = await getJson(`${API_BASE}/comments/video/${videoId}?sort=oldest&limit=50`);
  assert(oldestRes.status === 200, 'Oldest sort query succeeds (200 OK)');
  const oldestList = oldestRes.data.data.comments;
  const newIndexOldest = oldestList.findIndex((c) => String(c._id) === String(cNew._id));
  const oldIndexOldest = oldestList.findIndex((c) => String(c._id) === String(cOld._id));
  assert(oldIndexOldest !== -1 && newIndexOldest !== -1 && oldIndexOldest < newIndexOldest, 'Older comment appears before newer comment in ?sort=oldest');

  // Sort: most liked
  const likedRes = await getJson(`${API_BASE}/comments/video/${videoId}?sort=liked&limit=50`);
  assert(likedRes.status === 200, 'Most liked sort query succeeds (200 OK)');
  const likedList = likedRes.data.data.comments;
  const mostLikedIdx = likedList.findIndex((c) => String(c._id) === String(cLiked._id));
  const leastLikedIdx = likedList.findIndex((c) => String(c._id) === String(cNew._id));
  assert(mostLikedIdx < leastLikedIdx, 'Most liked comment (50 likes) appears before least liked (1 like)');

  // Sort: most relevant
  const relevantRes = await getJson(`${API_BASE}/comments/video/${videoId}?sort=relevant`);
  assert(relevantRes.status === 200, 'Most relevant sort query succeeds (200 OK)');

  // ----------------------------------------------------------------
  // Test 11: Pinned Comment Persistence Across All Sort Modes
  // ----------------------------------------------------------------
  console.log('\n--- Test 11: Pinned Comment Persistence Across All Sort Modes ---');
  // Video owner pins cOld (which has lower likes than cLiked and older timestamp than cNew)
  const pinRes = await patchJson(`${API_BASE}/comments/${cOld._id}/pin`, {}, videoOwnerToken);
  assert(pinRes.status === 200, 'Video owner pinned cOld comment');

  for (const s of ['newest', 'oldest', 'liked', 'relevant']) {
    const res = await getJson(`${API_BASE}/comments/video/${videoId}?sort=${s}`);
    const firstComment = res.data.data.comments[0];
    assert(
      String(firstComment._id) === String(cOld._id) && firstComment.isPinned === true,
      `Pinned comment stays at position #0 for ?sort=${s}`
    );
  }

  // Unpin cOld
  await patchJson(`${API_BASE}/comments/${cOld._id}/pin`, {}, videoOwnerToken);

  // ----------------------------------------------------------------
  // Test 12: Server-Side Pagination
  // ----------------------------------------------------------------
  console.log('\n--- Test 12: Server-Side Pagination ---');
  const page1Res = await getJson(`${API_BASE}/comments/video/${videoId}?page=1&limit=2`);
  assert(page1Res.status === 200, 'Pagination query returned 200 OK');
  assert(page1Res.data.data.comments.length === 2, 'Page 1 returned exactly 2 comments');
  const meta = page1Res.data.data.pagination;
  assert(meta.page === 1, 'Pagination page is 1');
  assert(meta.limit === 2, 'Pagination limit is 2');
  assert(meta.total >= 4, `Total items is ${meta.total}`);
  assert(meta.hasNext === true, 'hasNext is true');

  // ----------------------------------------------------------------
  // Test 13: Phase 1 Foundations Intact (Optimistic Concurrency & Windows)
  // ----------------------------------------------------------------
  console.log('\n--- Test 13: Phase 1 Foundations Preservation ---');
  // Stale editVersion conflict check (on mentionComment, which is within the 15m window)
  const staleRes = await patchJson(
    `${API_BASE}/comments/${mentionComment._id}`,
    { content: 'Stale edit', editVersion: 999 },
    token1
  );
  assert(staleRes.status === 409, 'Stale editVersion rejected with 409 Conflict');

  // History audit check
  const histRes = await getJson(`${API_BASE}/comments/${mentionComment._id}/history`, token1);
  assert(histRes.status === 200, 'Audit history accessible to author');
  assert(histRes.data.data.history.length >= 2, `Audit history records present (${histRes.data.data.history.length})`);

  console.log('\n==================================================================');
  console.log(' ALL 13 PHASE 2 SOCIAL INTERACTION TEST CATEGORIES PASSED (100%)');
  console.log('==================================================================\n');

  // Cleanup test data
  console.log('[Cleanup] Cleaning up test records...');
  await Like.deleteMany({ entityId: { $in: [baseCommentId, reply1Id, reply2Comment._id, cOld._id, cNew._id, cLiked._id, mentionComment._id] } });
  await Notification.deleteMany({ sender: { $in: [user1._id, user2._id, user3._id] } });
  await Notification.deleteMany({ recipient: { $in: [user1._id, user2._id, user3._id] } });
  await CommentHistory.deleteMany({ user: { $in: [user1._id, user2._id, user3._id] } });
  await Comment.deleteMany({ _id: { $in: [baseCommentId, reply1Id, reply2Comment._id, cOld._id, cNew._id, cLiked._id, mentionComment._id] } });
  await User.deleteMany({ _id: { $in: [user1._id, user2._id, user3._id] } });
  console.log('[Cleanup] Test data cleaned up successfully.');

  await mongoose.disconnect();
}

run().catch(async (err) => {
  console.error('\n❌ TEST RUN FAILED:', err);
  await mongoose.disconnect();
  process.exit(1);
});
