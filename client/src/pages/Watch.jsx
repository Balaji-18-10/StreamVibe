import React, { useState, useEffect, useRef, useCallback } from 'react';
import { useParams, Link, useNavigate } from 'react-router-dom';
import {
  ThumbsUp,
  ThumbsDown,
  Share2,
  Check,
  Sparkles,
  Loader2,
  ListPlus,
  MessageSquare,
  Flag,
  Download,
} from 'lucide-react';
import CustomVideoPlayer from '../components/video/CustomVideoPlayer.jsx';
import CommentsSection from '../components/video/CommentsSection.jsx';
import LiveChat from '../components/chat/LiveChat.jsx';
import VideoCard from '../components/video/VideoCard.jsx';
import SaveToPlaylistModal from '../components/playlist/SaveToPlaylistModal.jsx';
import ReportModal from '../components/video/ReportModal.jsx';
import Avatar from '../components/ui/Avatar.jsx';
import Button from '../components/ui/Button.jsx';
import Badge from '../components/ui/Badge.jsx';
import ErrorState from '../components/ui/ErrorState.jsx';
import { formatViews, formatTimeAgo, resolveMediaUrl } from '../utils/formatters.js';
import { videoService, likeService, subscriptionService, downloadService } from '../services/index.js';
import { useAuthStore } from '../store/authStore.js';

export default function Watch() {
  const { videoId } = useParams();
  const navigate = useNavigate();
  const { user, isAuthenticated } = useAuthStore();

  const [video, setVideo] = useState(null);
  const [recommended, setRecommended] = useState([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState(null);

  // Description expansion
  const [descriptionExpanded, setDescriptionExpanded] = useState(false);

  // Likes & Dislikes state
  const [likeCount, setLikeCount] = useState(0);
  const [_dislikeCount, setDislikeCount] = useState(0);
  const [reactionState, setReactionState] = useState({ isLiked: false, isDisliked: false });
  const [isLiking, setIsLiking] = useState(false);

  // Subscription state
  const [isSubscribed, setIsSubscribed] = useState(false);
  const [subscriberCount, setSubscriberCount] = useState(0);
  const [isSubscribing, setIsSubscribing] = useState(false);

  // Share state
  const [copied, setCopied] = useState(false);
  const [isSaveModalOpen, setIsSaveModalOpen] = useState(false);
  const [isReportModalOpen, setIsReportModalOpen] = useState(false);

  // Live Chat state
  const [isChatOpen, setIsChatOpen] = useState(true);
  const [isLargeScreen, setIsLargeScreen] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 1024 : true
  );

  useEffect(() => {
    const handleResize = () => {
      setIsLargeScreen(window.innerWidth >= 1024);
    };
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  // Ref to prevent duplicate view increments on React re-renders
  const viewIncrementedVideoIdRef = useRef(null);

  // ─── 1. Fetch Video Details & Recommendations ───────────────
  const fetchVideoDetails = useCallback(async () => {
    if (!videoId) return;

    setIsLoading(true);
    setError(null);

    try {
      // Parallel fetch for video details and recommendations
      const [videoRes, recRes] = await Promise.all([
        videoService.getById(videoId),
        videoService.getRecommended(videoId).catch(() => ({ data: { data: { videos: [] } } })),
      ]);

      if (videoRes.data?.success) {
        const v = videoRes.data.data.video;
        setVideo(v);
        setLikeCount(v.likeCount || 0);
        setDislikeCount(v.dislikeCount || 0);
        setSubscriberCount(v.owner?.subscriberCount || 0);

        setRecommended(recRes.data?.data?.videos || []);
      } else {
        throw new Error('Video not found');
      }
    } catch (err) {
      setError(err.response?.data?.message || err.message || 'Failed to load video');
    } finally {
      setIsLoading(false);
    }
  }, [videoId]);

  // ─── 2. Fetch User Reaction & Subscription Status ──────────
  const fetchUserSocialStatus = useCallback(async () => {
    if (!isAuthenticated || !videoId) return;

    try {
      const likeRes = await likeService.getStatus('video', videoId);
      if (likeRes.data?.success) {
        const isLiked = Boolean(likeRes.data.data.liked ?? likeRes.data.data.isLiked);
        const isDisliked = Boolean(likeRes.data.data.disliked ?? likeRes.data.data.isDisliked);
        setReactionState({ isLiked, isDisliked });
        if (typeof likeRes.data.data.likeCount === 'number') {
          setLikeCount(likeRes.data.data.likeCount);
        }
        if (typeof likeRes.data.data.dislikeCount === 'number') {
          setDislikeCount(likeRes.data.data.dislikeCount);
        }
      }
    } catch {
      // Ignored for guests / unauthenticated
    }
  }, [isAuthenticated, videoId]);

  const fetchChannelSubStatus = useCallback(async (ownerId) => {
    if (!isAuthenticated || !ownerId) return;
    try {
      const subRes = await subscriptionService.getStatus(ownerId);
      if (subRes.data?.success) {
        setIsSubscribed(Boolean(subRes.data.data.subscribed ?? subRes.data.data.isSubscribed));
      }
    } catch {
      // Ignored for unauthenticated
    }
  }, [isAuthenticated]);

  useEffect(() => {
    fetchVideoDetails();
  }, [fetchVideoDetails]);

  useEffect(() => {
    fetchUserSocialStatus();
  }, [fetchUserSocialStatus]);

  useEffect(() => {
    if (video?.owner?._id) {
      fetchChannelSubStatus(video.owner._id);
    }
  }, [video?.owner?._id, fetchChannelSubStatus]);

  // ─── 3. Safe Single View Increment ─────────────────────────
  const handleRecordView = useCallback(() => {
    if (viewIncrementedVideoIdRef.current === videoId) return;
    viewIncrementedVideoIdRef.current = videoId;

    videoService
      .incrementView(videoId)
      .then(() => {
        setVideo((prev) => (prev ? { ...prev, views: (prev.views || 0) + 1 } : prev));
      })
      .catch((err) => {
        console.warn('View increment notice:', err.message);
      });
  }, [videoId]);

  // ─── 4. Like / Dislike Handlers ─────────────────────────────
  const handleToggleReaction = async (type) => {
    if (!isAuthenticated) {
      navigate('/login');
      return;
    }
    if (isLiking) return;

    setIsLiking(true);
    try {
      const res = await likeService.toggle('video', videoId, type);
      if (res.data?.success) {
        const isLiked = Boolean(res.data.data.liked ?? res.data.data.isLiked);
        const isDisliked = Boolean(res.data.data.disliked ?? res.data.data.isDisliked);
        const newLikes = res.data.data.likeCount;
        const newDislikes = res.data.data.dislikeCount;
        setReactionState({ isLiked, isDisliked });
        setLikeCount(newLikes);
        setDislikeCount(newDislikes);
      }
    } catch (err) {
      alert(err.response?.data?.message || 'Failed to update reaction.');
    } finally {
      setIsLiking(false);
    }
  };

  // ─── 5. Subscribe / Unsubscribe Handler ────────────────────
  const handleToggleSubscribe = async () => {
    if (!isAuthenticated) {
      navigate('/login');
      return;
    }
    if (!video?.owner?._id || isSubscribing) return;

    if (user?._id && String(user._id) === String(video.owner._id)) {
      alert('You cannot subscribe to your own channel.');
      return;
    }

    setIsSubscribing(true);
    try {
      const res = await subscriptionService.toggle(video.owner._id);
      if (res.data?.success) {
        const newSubStatus = Boolean(res.data.data.subscribed ?? res.data.data.isSubscribed);
        const newCount = res.data.data.subscriberCount;
        setIsSubscribed(newSubStatus);
        setSubscriberCount(newCount);
      }
    } catch (err) {
      alert(err.response?.data?.message || 'Failed to update subscription.');
    } finally {
      setIsSubscribing(false);
    }
  };

  // ─── 6. Share Link Copy Handler ─────────────────────────────
  const handleShare = () => {
    navigator.clipboard.writeText(window.location.href);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  // ─── 7. Video Download Handler ─────────────────────────────
  const [downloadState, setDownloadState] = useState({
    loading: false,
    status: null,
    message: '',
  });

  const handleDownload = async () => {
    if (!isAuthenticated) {
      navigate('/login?redirect=/watch/' + videoId);
      return;
    }

    if (video.source === 'youtube' || video.sourceType === 'youtube' || video.youtubeVideoId) {
      setDownloadState({
        loading: false,
        status: 'error',
        message: 'Videos sourced from YouTube cannot be downloaded directly due to third-party terms.',
      });
      return;
    }

    setDownloadState({ loading: true, status: 'loading', message: 'Authorizing download...' });

    try {
      const res = await downloadService.requestDownload(videoId);
      if (res.data?.success) {
        const { downloadId, sessionToken, isDuplicate } = res.data.data;
        const fileUrl = downloadService.getFileUrl(downloadId);
        const token = localStorage.getItem('accessToken');

        const response = await fetch(fileUrl, {
          headers: {
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
            ...(sessionToken ? { 'X-Download-Token': sessionToken } : {}),
          },
        });

        if (!response.ok) {
          const errData = await response.json().catch(() => null);
          throw new Error(errData?.message || 'Failed to stream video file');
        }

        const filename = `${(video.title || 'video').replace(/[^a-zA-Z0-9_\-. ]/g, '').trim() || 'video'}.mp4`;
        let downloadedBytes = 0;
        let savedDirectly = false;

        // Large file optimization: Use File System Access API streaming where supported
        // Streams chunks directly to disk with zero heap memory buffering
        if (typeof window.showSaveFilePicker === 'function' && response.body) {
          try {
            const fileHandle = await window.showSaveFilePicker({
              suggestedName: filename,
              types: [
                {
                  description: 'Video file',
                  accept: { 'video/mp4': ['.mp4'], 'video/*': ['.mp4', '.webm', '.mkv'] },
                },
              ],
            });
            const writableStream = await fileHandle.createWritable();
            const reader = response.body.getReader();
            while (true) {
              const { done, value } = await reader.read();
              if (done) break;
              downloadedBytes += value.length;
              await writableStream.write(value);
            }
            await writableStream.close();
            savedDirectly = true;
          } catch (pickerErr) {
            if (pickerErr.name === 'AbortError') {
              // User cancelled save dialog — abort cleanly without recording completion
              setDownloadState({ loading: false, status: null, message: '' });
              return;
            }
            // Fall back to blob if picker fails
          }
        }

        if (!savedDirectly) {
          // Fallback for browsers without File System Access API (Safari, Firefox, non-secure context)
          const blob = await response.blob();
          downloadedBytes = blob.size || 0;
          const blobUrl = window.URL.createObjectURL(blob);

          const a = document.createElement('a');
          a.href = blobUrl;
          a.download = filename;
          document.body.appendChild(a);
          a.click();
          a.remove();
          window.URL.revokeObjectURL(blobUrl);
        }

        // Mark completed
        await downloadService.completeDownload(downloadId, { fileSize: downloadedBytes });

        setDownloadState({
          loading: false,
          status: 'completed',
          message: isDuplicate
            ? 'Saved to device (24h duplicate window active).'
            : 'Download completed! Saved to device.',
        });
      }
    } catch (err) {
      setDownloadState({
        loading: false,
        status: 'error',
        message: err.response?.data?.message || err.message || 'Download authorization failed',
      });
    }
  };

  if (isLoading) {
    return (
      <div className="flex flex-col items-center justify-center min-h-[60vh] gap-4">
        <Loader2 className="w-10 h-10 text-[#FF3038] animate-spin" />
        <p className="text-xs text-sv-text-muted font-medium">Loading video player...</p>
      </div>
    );
  }

  if (error || !video) {
    return (
      <div className="py-16">
        <ErrorState
          title="Video Unavailable"
          message={error || 'This video could not be found or has been removed.'}
          onRetry={fetchVideoDetails}
        />
      </div>
    );
  }

  const owner = video.owner || {};
  const isOwner = user?._id && String(user._id) === String(owner._id);
  const isYouTube = video.source === 'youtube' || video.sourceType === 'youtube' || Boolean(video.youtubeVideoId);
  const channelDisplayName = isYouTube
    ? (video.youtubeChannel?.channelTitle || owner.displayName || owner.username || 'YouTube Creator')
    : (owner.displayName || owner.username || 'Creator');

  return (
    <div className="w-full max-w-[1920px] mx-auto flex flex-col lg:flex-row gap-6 xl:gap-8">
      {/* ─── Left Column: Player, Video Info, Creator, Comments ──── */}
      <div className="flex-1 min-w-0 flex flex-col gap-4">
        {/* 1. Custom Video Player */}
        <CustomVideoPlayer
          url={resolveMediaUrl(video.videoFile) || resolveMediaUrl(video.videoUrl)}
          thumbnail={resolveMediaUrl(video.thumbnail)}
          title={video.title}
          source={video.source || video.sourceType}
          youtubeVideoId={video.youtubeVideoId}
          onPlay={handleRecordView}
        />

        {/* 2. Video Title */}
        <h1 className="text-lg sm:text-xl md:text-2xl font-bold text-sv-text tracking-tight leading-snug">
          {video.title}
        </h1>

        {/* 3. Creator Bar & Social Actions */}
        <div className="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-sv-border">
          {/* Creator Profile */}
          <div className="flex items-center gap-3">
            <Link to={`/@${owner.username}`} className="group">
              <Avatar
                src={owner.avatar?.url || owner.avatar}
                name={owner.displayName || owner.username}
                size="md"
                border
              />
            </Link>

            <div className="flex flex-col">
              <div className="flex items-center gap-2">
                <Link
                  to={`/@${owner.username}`}
                  className="text-sm font-bold text-sv-text hover:text-[#FF3038] transition-colors truncate max-w-[200px]"
                >
                  {channelDisplayName}
                </Link>
                {isYouTube && (
                  <span className="px-1.5 py-0.5 rounded bg-red-500/15 text-red-500 text-[10px] font-semibold border border-red-500/25">
                    YouTube
                  </span>
                )}
              </div>
              <span className="text-xs text-sv-text-subtle">
                {subscriberCount} {subscriberCount === 1 ? 'subscriber' : 'subscribers'}
              </span>
            </div>

            {/* Subscribe Button */}
            {!isOwner && (
              <Button
                variant={isSubscribed ? 'secondary' : 'primary'}
                size="sm"
                onClick={handleToggleSubscribe}
                isLoading={isSubscribing}
                className="ml-2 rounded-full font-bold px-5"
              >
                {isSubscribed ? 'Subscribed' : 'Subscribe'}
              </Button>
            )}
          </div>

          {/* Social Action Buttons */}
          <div className="flex items-center gap-2">
            {/* Like / Dislike Pill */}
            <div className="flex items-center bg-sv-card border border-sv-border rounded-full overflow-hidden">
              <button
                type="button"
                onClick={() => handleToggleReaction('like')}
                className={`flex items-center gap-2 px-4 py-2 text-xs font-semibold hover:bg-sv-subtle transition-colors cursor-pointer ${
                  reactionState.isLiked ? 'text-[#FF3038]' : 'text-sv-text-secondary'
                }`}
                title="I like this"
              >
                <ThumbsUp className={`w-4 h-4 ${reactionState.isLiked ? 'fill-current' : ''}`} />
                <span>{likeCount}</span>
              </button>
              <div className="w-[1px] h-5 bg-sv-border" />
              <button
                type="button"
                onClick={() => handleToggleReaction('dislike')}
                className={`px-3.5 py-2 text-xs hover:bg-sv-subtle transition-colors cursor-pointer ${
                  reactionState.isDisliked ? 'text-[#FF3038]' : 'text-sv-text-muted hover:text-sv-text'
                }`}
                title="I dislike this"
              >
                <ThumbsDown className={`w-4 h-4 ${reactionState.isDisliked ? 'fill-current' : ''}`} />
              </button>
            </div>

            {/* Share Button */}
            <Button
              variant="secondary"
              size="sm"
              leftIcon={copied ? Check : Share2}
              onClick={handleShare}
              className="rounded-full"
            >
              {copied ? 'Copied!' : 'Share'}
            </Button>

            {/* Save to Playlist / Watch Later */}
            <Button
              variant="secondary"
              size="sm"
              leftIcon={ListPlus}
              onClick={() => {
                if (!isAuthenticated) {
                  navigate('/login?redirect=/watch/' + videoId);
                  return;
                }
                setIsSaveModalOpen(true);
              }}
              className="rounded-full"
            >
              Save
            </Button>

            {/* Download Video Button */}
            <Button
              variant="secondary"
              size="sm"
              leftIcon={downloadState.loading ? Loader2 : downloadState.status === 'completed' ? Check : Download}
              onClick={handleDownload}
              disabled={downloadState.loading}
              className={`rounded-full transition-all ${
                downloadState.status === 'completed'
                  ? 'text-sv-success border-emerald-500/40 bg-emerald-500/10'
                  : downloadState.status === 'error'
                  ? 'text-sv-danger border-rose-500/40'
                  : ''
              }`}
              title="Download video for offline viewing"
            >
              {downloadState.loading
                ? 'Authorizing...'
                : downloadState.status === 'completed'
                ? 'Downloaded'
                : 'Download'}
            </Button>

            {/* Report Video Button */}
            <Button
              variant="secondary"
              size="sm"
              leftIcon={Flag}
              onClick={() => {
                if (!isAuthenticated) {
                  navigate('/login?redirect=/watch/' + videoId);
                  return;
                }
                setIsReportModalOpen(true);
              }}
              className="rounded-full text-sv-text-muted hover:text-red-500"
              title="Report this video"
            >
              Report
            </Button>

            {/* Live Chat Toggle Button */}
            <Button
              variant={isChatOpen ? 'primary' : 'secondary'}
              size="sm"
              leftIcon={MessageSquare}
              onClick={() => setIsChatOpen((prev) => !prev)}
              className="rounded-full"
              title={isChatOpen ? 'Hide Live Chat' : 'Show Live Chat'}
            >
              {isChatOpen ? 'Chat' : 'Show Chat'}
            </Button>
          </div>
        </div>

        {/* Download notification banner */}
        {downloadState.message && (
          <div
            className={`p-3 rounded-2xl border text-xs flex items-center justify-between gap-3 animate-fade-in ${
              downloadState.status === 'error'
                ? 'bg-sv-danger-muted border-rose-500/40 text-sv-danger'
                : 'bg-sv-success-muted border-emerald-500/40 text-sv-success'
            }`}
          >
            <span>{downloadState.message}</span>
            <div className="flex items-center gap-3 shrink-0">
              <Link to="/downloads" className="underline font-semibold hover:opacity-80">
                View Downloads Page
              </Link>
              <button
                type="button"
                onClick={() => setDownloadState({ loading: false, status: null, message: '' })}
                className="hover:opacity-75 cursor-pointer text-sv-text-muted hover:text-sv-text"
              >
                ✕
              </button>
            </div>
          </div>
        )}

        {/* 4. Description & Metadata Box */}
        <div className="p-4 rounded-2xl bg-sv-card border border-sv-border flex flex-col gap-2.5">
          <div className="flex flex-wrap items-center gap-3 text-xs font-semibold text-sv-text-secondary">
            <span>{formatViews(video.views)}</span>
            <span>•</span>
            <span>{formatTimeAgo(video.createdAt)}</span>
            {video.category && (
              <>
                <span>•</span>
                <Badge variant="accent">{video.category}</Badge>
              </>
            )}
          </div>

          {/* Description Text */}
          <div className="text-xs sm:text-sm text-sv-text-secondary whitespace-pre-line leading-relaxed">
            {video.description ? (
              descriptionExpanded ? (
                video.description
              ) : (
                <span className="line-clamp-3">{video.description}</span>
              )
            ) : (
              <span className="text-sv-text-subtle italic">No description provided.</span>
            )}
          </div>

          {video.description && video.description.length > 150 && (
            <button
              type="button"
              onClick={() => setDescriptionExpanded((prev) => !prev)}
              className="self-start text-xs font-bold text-sv-text hover:text-[#FF3038] mt-1 transition-colors cursor-pointer"
            >
              {descriptionExpanded ? 'Show less' : '...Show more'}
            </button>
          )}

          {/* Tags */}
          {video.tags && video.tags.length > 0 && (
            <div className="flex flex-wrap gap-1.5 pt-2 border-t border-sv-border">
              {video.tags.map((tag, idx) => (
                <span key={idx} className="text-xs text-[#FF3038] hover:underline cursor-pointer">
                  #{tag}
                </span>
              ))}
            </div>
          )}
        </div>

        {/* Mobile Live Chat (visible on smaller screens when toggled open) */}
        {!isLargeScreen && (
          <div className="block lg:hidden">
            <LiveChat
              videoId={video._id}
              videoOwnerId={owner._id}
              isOpen={isChatOpen}
              onToggleOpen={() => setIsChatOpen((prev) => !prev)}
            />
          </div>
        )}

        {/* 5. Comments Section */}
        <CommentsSection
          videoId={video._id}
          videoOwnerId={owner._id}
          totalComments={video.commentCount || 0}
        />
      </div>

      {/* ─── Right Column: Recommendations Sidebar ──────────────── */}
      <aside className="w-full lg:w-80 xl:w-96 shrink-0 flex flex-col gap-4">
        {/* Desktop Live Chat (visible on lg+ screens) */}
        {isLargeScreen && (
          <div className="hidden lg:block">
            <LiveChat
              videoId={video._id}
              videoOwnerId={owner._id}
              isOpen={isChatOpen}
              onToggleOpen={() => setIsChatOpen((prev) => !prev)}
            />
          </div>
        )}

        <div className="flex items-center gap-2 pb-1 border-b border-sv-border">
          <Sparkles className="w-4 h-4 text-[#FF3038]" />
          <h3 className="text-sm font-bold text-sv-text">Recommended Videos</h3>
        </div>

        {recommended.length > 0 ? (
          <div className="flex flex-col gap-4">
            {recommended.map((recVideo) => (
              <VideoCard key={recVideo._id} video={recVideo} />
            ))}
          </div>
        ) : (
          <div className="py-12 text-center text-xs text-sv-text-subtle">
            No related videos found for this topic.
          </div>
        )}
      </aside>

      <SaveToPlaylistModal
        video={video}
        isOpen={isSaveModalOpen}
        onClose={() => setIsSaveModalOpen(false)}
      />

      <ReportModal
        isOpen={isReportModalOpen}
        onClose={() => setIsReportModalOpen(false)}
        entityType="Video"
        entityId={video._id}
        entityTitle={video.title}
      />
    </div>
  );
}
