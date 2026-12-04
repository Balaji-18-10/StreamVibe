import './src/config/env.js';
import mongoose from 'mongoose';
import { connectDB } from './src/config/db.js';
import Video from './src/models/Video.model.js';
import User from './src/models/User.model.js';
import Comment from './src/models/Comment.model.js';
import CommentHistory from './src/models/CommentHistory.model.js';

const API_BASE = 'http://localhost:5000/api/v1';

async function postJson(url, data, token) {
  const payload = {
    captchaToken: 'STREAMVIBE_TEST_CAPTCHA_PASS_TOKEN',
    ...data,
  };
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers['Authorization'] = `Bearer ${token}`;
  const res = await fetch(url, { method: 'POST', headers, body: JSON.stringify(payload) });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, ok: res.ok, data: json };
}

async function patchJson(url, data, token) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers['Authorization'] = `Bearer ${token}`;
  const res = await fetch(url, { method: 'PATCH', headers, body: JSON.stringify(data) });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, ok: res.ok, data: json };
}

async function getJson(url, token) {
  const headers = {};
  if (token) headers['Authorization'] = `Bearer ${token}`;
  const res = await fetch(url, { method: 'GET', headers });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, ok: res.ok, data: json };
}

async function deleteJson(url, token) {
  const headers = {};
  if (token) headers['Authorization'] = `Bearer ${token}`;
  const res = await fetch(url, { method: 'DELETE', headers });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, ok: res.ok, data: json };
}

function assert(condition, message) {
  if (!condition) {
    console.error(`❌ ASSERTION FAILED: ${message}`);
    throw new Error(message);
  } else {
    console.log(`  ✅ PASS: ${message}`);
  }
}

async function run() {
  console.log('==================================================================');
  console.log(' PHASE 1: ADVANCED COMMENTING SYSTEM TEST SUITE');
  console.log('==================================================================\n');

  await connectDB();

  const ts = Date.now();
  // 1. Setup Test Users
  console.log('[Setup] Registering test users...');
  const authorData = {
    username: `comment_author_${ts}`,
    email: `author_${ts}@test.streamvibe.io`,
    password: 'Password123!',
    displayName: 'Comment Author Pro',
  };
  const otherData = {
    username: `comment_other_${ts}`,
    email: `other_${ts}@test.streamvibe.io`,
    password: 'Password123!',
    displayName: 'Other Commenter',
  };

  const regAuthor = await postJson(`${API_BASE}/auth/register`, authorData);
  assert(regAuthor.status === 201, 'Author registered successfully');
  const authorToken = regAuthor.data.data.accessToken || regAuthor.data.data.token;
  const authorId = regAuthor.data.data.user._id;

  const regOther = await postJson(`${API_BASE}/auth/register`, otherData);
  assert(regOther.status === 201, 'Other user registered successfully');
  const otherToken = regOther.data.data.accessToken || regOther.data.data.token;
  const otherId = regOther.data.data.user._id;

  // Find a target video
  const video = await Video.findOne({ isPublished: true, status: 'ready' });
  assert(video !== null, `Target video found: "${video.title}" (${video._id})`);
  const videoId = String(video._id);

  console.log('\n--- Test 1: Creating Comments with Language and Location ---');
  const createRes = await postJson(
    `${API_BASE}/comments/video/${videoId}`,
    {
      content: 'This is an awesome stream! <script>alert("xss")</script>',
      location: 'San Francisco, CA',
      originalLanguage: 'en',
    },
    authorToken
  );
  if (createRes.status !== 201) {
    console.error('Create comment failed with status:', createRes.status, 'Body:', createRes.data);
  }
  assert(createRes.status === 201, 'Comment created with 201 status');
  const comment1 = createRes.data.data.comment;
  assert(comment1._id, 'Comment has valid _id');
  assert(!comment1.content.includes('<script>'), 'XSS script tags are sanitized out');
  assert(comment1.content.includes('This is an awesome stream!'), 'Content preserved after sanitization');
  assert(comment1.location === 'San Francisco, CA', 'Location properly recorded: San Francisco, CA');
  assert(comment1.originalLanguage === 'en', 'Original language is recorded as "en"');
  assert(comment1.editVersion === 1, 'Initial editVersion is 1');
  assert(comment1.isEdited === false, 'isEdited is false');
  assert(comment1.isDeleted === false, 'isDeleted is false');

  console.log('\n--- Test 2: Displaying User Information ---');
  const listRes = await getJson(`${API_BASE}/comments/video/${videoId}?sort=newest`);
  assert(listRes.status === 200, 'Comments list returned 200 OK');
  const foundComment = listRes.data.data.comments.find((c) => String(c._id) === String(comment1._id));
  assert(foundComment !== undefined, 'Created comment is returned in feed');
  const authorInfo = foundComment.author || foundComment.user;
  assert(authorInfo.username === authorData.username, `Author username matches @${authorData.username}`);
  assert(authorInfo.displayName === authorData.displayName, `Author displayName matches "${authorData.displayName}"`);
  assert(foundComment.location === 'San Francisco, CA', 'Location is included in public comment response');
  assert(foundComment.createdAt !== undefined, 'Posted date/time is present');

  console.log('\n--- Test 3: Editing Own Comments ---');
  const editRes = await patchJson(
    `${API_BASE}/comments/${comment1._id}`,
    {
      content: 'Updated content with fresh insights! 🚀',
      location: 'Oakland, CA',
      editVersion: 1,
    },
    authorToken
  );
  assert(editRes.status === 200, 'Author successfully edited own comment');
  const editedComment = editRes.data.data.comment;
  assert(editedComment.content === 'Updated content with fresh insights! 🚀', 'Content updated');
  assert(editedComment.location === 'Oakland, CA', 'Location updated to Oakland, CA');
  assert(editedComment.isEdited === true, 'isEdited flag set to true');
  assert(editedComment.editedAt !== null, 'editedAt timestamp is populated');
  assert(editedComment.editVersion === 2, 'editVersion incremented to 2');

  console.log('\n--- Test 4: Preventing Edits by Other Users ---');
  const unauthorizedEdit = await patchJson(
    `${API_BASE}/comments/${comment1._id}`,
    {
      content: 'Hacked comment by someone else!',
      editVersion: 2,
    },
    otherToken
  );
  assert(unauthorizedEdit.status === 403, 'Other user edit rejected with 403 Forbidden');
  assert(
    unauthorizedEdit.data.message.includes('Not authorized'),
    `Rejection message: "${unauthorizedEdit.data.message}"`
  );

  console.log('\n--- Test 5: Enforcing the 15-Minute Edit Window ---');
  // Simulate comment created 20 minutes ago directly on collection
  const twentyMinsAgo = new Date(Date.now() - 20 * 60 * 1000);
  await Comment.collection.updateOne(
    { _id: new mongoose.Types.ObjectId(String(comment1._id)) },
    { $set: { createdAt: twentyMinsAgo } }
  );
  const expiredEdit = await patchJson(
    `${API_BASE}/comments/${comment1._id}`,
    {
      content: 'Trying to edit after 20 minutes...',
      editVersion: 2,
    },
    authorToken
  );
  assert(expiredEdit.status === 403, 'Edit after 15 minutes rejected with 403 Forbidden');
  assert(
    expiredEdit.data.message.includes('within 15 minutes'),
    `Rejection message: "${expiredEdit.data.message}"`
  );
  // Restore createdAt for further tests
  await Comment.collection.updateOne(
    { _id: new mongoose.Types.ObjectId(String(comment1._id)) },
    { $set: { createdAt: new Date() } }
  );

  console.log('\n--- Test 6: Deleting Own Comments (Standalone) ---');
  // Create another comment to test standalone deletion
  const standaloneRes = await postJson(
    `${API_BASE}/comments/video/${videoId}`,
    { content: 'Standalone comment to be deleted' },
    authorToken
  );
  const standaloneId = standaloneRes.data.data.comment._id;
  const deleteRes = await deleteJson(`${API_BASE}/comments/${standaloneId}`, authorToken);
  assert(deleteRes.status === 200, 'Author deleted comment within window');
  assert(deleteRes.data.data.isDeleted === true, 'Soft deletion response returned');

  // Verify it is excluded from top-level list since it has 0 replies
  const listAfterDelete = await getJson(`${API_BASE}/comments/video/${videoId}`);
  const shouldBeMissing = listAfterDelete.data.data.comments.find((c) => String(c._id) === String(standaloneId));
  assert(shouldBeMissing === undefined, 'Standalone deleted comment with no replies is excluded from list');

  console.log('\n--- Test 7: Preventing Deletion by Other Users ---');
  const deleteTargetRes = await postJson(
    `${API_BASE}/comments/video/${videoId}`,
    { content: 'Target comment for unauthorized delete' },
    authorToken
  );
  const deleteTargetId = deleteTargetRes.data.data.comment._id;
  const unauthDelete = await deleteJson(`${API_BASE}/comments/${deleteTargetId}`, otherToken);
  assert(unauthDelete.status === 403, 'Other user delete rejected with 403 Forbidden');

  console.log('\n--- Test 8: Enforcing the Deletion Time Limit ---');
  await Comment.collection.updateOne(
    { _id: new mongoose.Types.ObjectId(String(deleteTargetId)) },
    { $set: { createdAt: twentyMinsAgo } }
  );
  const expiredDelete = await deleteJson(`${API_BASE}/comments/${deleteTargetId}`, authorToken);
  assert(expiredDelete.status === 403, 'Delete after 15 minutes rejected with 403 Forbidden');
  assert(
    expiredDelete.data.message.includes('within 15 minutes'),
    `Rejection message: "${expiredDelete.data.message}"`
  );

  console.log('\n--- Test 9: Preserving Replies After Parent Deletion ---');
  // Create parent comment
  const parentRes = await postJson(
    `${API_BASE}/comments/video/${videoId}`,
    { content: 'Parent comment with thoughtful discussion' },
    authorToken
  );
  const parentId = parentRes.data.data.comment._id;

  // Post reply from other user
  const replyRes = await postJson(
    `${API_BASE}/comments/video/${videoId}`,
    {
      content: 'I completely agree with your point!',
      parentComment: parentId,
      location: 'Berlin, Germany',
    },
    otherToken
  );
  assert(replyRes.status === 201, 'Reply posted under parent comment');
  const replyId = replyRes.data.data.comment._id;

  // Author deletes parent comment
  const delParentRes = await deleteJson(`${API_BASE}/comments/${parentId}`, authorToken);
  assert(delParentRes.status === 200, 'Parent comment deleted by author');

  // Fetch comments: parent should be present as soft-deleted placeholder because it has replies
  const listWithThread = await getJson(`${API_BASE}/comments/video/${videoId}`);
  const softDeletedParent = listWithThread.data.data.comments.find((c) => String(c._id) === String(parentId));
  assert(softDeletedParent !== undefined, 'Parent comment is retained in feed for replies thread');
  assert(softDeletedParent.isDeleted === true, 'Parent comment is marked isDeleted: true');
  assert(softDeletedParent.content === '[This comment has been deleted]', 'Parent content replaced with placeholder');
  assert(softDeletedParent.replyCount >= 1, `Reply count preserved (${softDeletedParent.replyCount})`);

  // Fetch replies of parent
  const repliesRes = await getJson(`${API_BASE}/comments/${parentId}/replies`);
  assert(repliesRes.status === 200, 'Replies endpoint returns 200 OK');
  const childReply = repliesRes.data.data.replies.find((r) => String(r._id) === String(replyId));
  assert(childReply !== undefined, 'Child reply preserved and accessible');
  assert(childReply.content === 'I completely agree with your point!', 'Child reply content intact');
  assert(childReply.location === 'Berlin, Germany', 'Child reply location intact');

  console.log('\n--- Test 10: Comment History Audit Trail ---');
  // Author fetches history of comment1 (which was created and edited)
  const historyRes = await getJson(`${API_BASE}/comments/${comment1._id}/history`, authorToken);
  assert(historyRes.status === 200, 'Author retrieved comment history');
  const historyList = historyRes.data.data.history;
  assert(historyList.length >= 2, `History contains ${historyList.length} entries`);
  assert(historyList.some((h) => h.action === 'create'), 'Contains "create" action entry');
  assert(historyList.some((h) => h.action === 'edit'), 'Contains "edit" action entry');

  // Verify unauthorized user cannot view comment history
  const unauthHistory = await getJson(`${API_BASE}/comments/${comment1._id}/history`, otherToken);
  assert(unauthHistory.status === 403, 'Unrelated user blocked from viewing comment history (403)');

  console.log('\n--- Test 11: Simultaneous Edit Conflicts (Optimistic Concurrency) ---');
  // Create fresh comment for concurrency test
  const ccRes = await postJson(
    `${API_BASE}/comments/video/${videoId}`,
    { content: 'Concurrency test base comment' },
    authorToken
  );
  const ccId = ccRes.data.data.comment._id;
  assert(ccRes.data.data.comment.editVersion === 1, 'Initial editVersion is 1');

  // Session A updates with editVersion 1
  const sessionA = await patchJson(
    `${API_BASE}/comments/${ccId}`,
    { content: 'Session A updated text', editVersion: 1 },
    authorToken
  );
  assert(sessionA.status === 200, 'Session A update succeeded');
  assert(sessionA.data.data.comment.editVersion === 2, 'editVersion became 2');

  // Session B attempts update with stale editVersion 1
  const sessionB = await patchJson(
    `${API_BASE}/comments/${ccId}`,
    { content: 'Session B conflicting update', editVersion: 1 },
    authorToken
  );
  assert(sessionB.status === 409, 'Session B conflicting update rejected with 409 Conflict');
  assert(
    sessionB.data.message.includes('modified by another session'),
    `Conflict message: "${sessionB.data.message}"`
  );

  console.log('\n--- Test 12: Existing Regression Tests (Sorting & Pinning) ---');
  // Video owner pins top-level comment
  // Log in as video owner
  const videoDoc = await Video.findById(videoId);
  const ownerId = videoDoc.owner?._id || videoDoc.owner;
  const ownerUser = await User.findById(ownerId);
  let ownerToken = null;
  if (ownerUser) {
    const { generateAccessToken } = await import('./src/utils/jwt.js');
    ownerToken = generateAccessToken({
      _id: ownerUser._id,
      username: ownerUser.username,
      email: ownerUser.email,
      role: ownerUser.role,
      avatar: ownerUser.avatar,
    });
  }

  if (ownerToken) {
    const pinRes = await patchJson(`${API_BASE}/comments/${ccId}/pin`, {}, ownerToken);
    assert(pinRes.status === 200, 'Video owner can pin comment');
    assert(pinRes.data.data.isPinned === true, 'Comment isPinned set to true');

    // Unpin
    const unpinRes = await patchJson(`${API_BASE}/comments/${ccId}/pin`, {}, ownerToken);
    assert(unpinRes.status === 200, 'Video owner can unpin comment');
    assert(unpinRes.data.data.isPinned === false, 'Comment isPinned set to false');
  }

  // Test sort options
  const topList = await getJson(`${API_BASE}/comments/video/${videoId}?sort=top`);
  assert(topList.status === 200, 'Top comments sort query succeeds');
  const newestList = await getJson(`${API_BASE}/comments/video/${videoId}?sort=newest`);
  assert(newestList.status === 200, 'Newest comments sort query succeeds');

  console.log('\n==================================================================');
  console.log(' ALL 12 COMMENT SYSTEM TEST CATEGORIES PASSED WITH 100% SUCCESS!');
  console.log('==================================================================\n');

  // Clean up test records
  console.log('[Cleanup] Cleaning up test users and test comments...');
  await CommentHistory.deleteMany({ comment: { $in: [comment1._id, standaloneId, deleteTargetId, parentId, replyId, ccId] } });
  await Comment.deleteMany({ _id: { $in: [comment1._id, standaloneId, deleteTargetId, parentId, replyId, ccId] } });
  await User.deleteMany({ _id: { $in: [authorId, otherId] } });
  console.log('[Cleanup] Test data cleaned up successfully.');

  await mongoose.disconnect();
}

run().catch(async (err) => {
  console.error('\n❌ TEST RUN FAILED:', err);
  await mongoose.disconnect();
  process.exit(1);
});
