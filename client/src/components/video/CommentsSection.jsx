import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  MessageSquare,
  ThumbsUp,
  ThumbsDown,
  Pin,
  MoreVertical,
  Edit2,
  Trash2,
  Loader2,
  ChevronDown,
  ChevronUp,
  Flag,
  MapPin,
  History,
  AlertTriangle,
  X,
  Clock,
  ArrowUpDown,
  Reply as ReplyIcon,
  Languages,
  ShieldAlert,
} from 'lucide-react';
import Avatar from '../ui/Avatar.jsx';
import Button from '../ui/Button.jsx';
import ReportModal from './ReportModal.jsx';
import { formatTimeAgo } from '../../utils/formatters.js';
import { commentService, likeService } from '../../services/index.js';
import { useAuthStore } from '../../store/authStore.js';
import { MentionDropdown, FormattedCommentText } from './MentionAutocomplete.jsx';

export const TRANSLATION_LANGUAGES = {
  ta: 'Tamil',
  en: 'English',
  hi: 'Hindi',
  es: 'Spanish',
  fr: 'French',
  de: 'German',
  te: 'Telugu',
  bn: 'Bengali',
  ar: 'Arabic',
  ja: 'Japanese',
  zh: 'Chinese',
  ko: 'Korean',
  ru: 'Russian',
  pt: 'Portuguese',
  it: 'Italian',
};

const SORT_OPTIONS = [
  { key: 'relevant', label: 'Most Relevant' },
  { key: 'newest', label: 'Newest First' },
  { key: 'oldest', label: 'Oldest First' },
  { key: 'liked', label: 'Most Liked' },
];

export default function CommentsSection({ videoId, videoOwnerId, totalComments = 0 }) {
  const { user, isAuthenticated } = useAuthStore();

  const [comments, setComments] = useState([]);
  const [sort, setSort] = useState('relevant');
  const [sortMenuOpen, setSortMenuOpen] = useState(false);
  const sortMenuRef = useRef(null);

  const [newCommentText, setNewCommentText] = useState('');
  const [newLocation, setNewLocation] = useState('');
  const [showLocationInput, setShowLocationInput] = useState(false);
  const [mentionQuery, setMentionQuery] = useState(null);
  const textareaRef = useRef(null);

  const [pagination, setPagination] = useState(null);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState(null);

  // Phase 4: Rate limit & CAPTCHA state
  const [cooldownSeconds, setCooldownSeconds] = useState(0);
  const [captchaChallenge, setCaptchaChallenge] = useState(null);
  const [captchaAnswer, setCaptchaAnswer] = useState('');
  const [heldNotice, setHeldNotice] = useState(null);
  const [rateLimitNotice, setRateLimitNotice] = useState(null);

  // Countdown timer for progressive rate limit cooldown
  useEffect(() => {
    if (cooldownSeconds <= 0) return;
    const timer = setInterval(() => {
      setCooldownSeconds((prev) => (prev > 1 ? prev - 1 : 0));
    }, 1000);
    return () => clearInterval(timer);
  }, [cooldownSeconds]);

  // Close sort menu on click outside
  useEffect(() => {
    const handleClickOutside = (e) => {
      if (sortMenuRef.current && !sortMenuRef.current.contains(e.target)) {
        setSortMenuOpen(false);
      }
    };
    if (sortMenuOpen) {
      document.addEventListener('mousedown', handleClickOutside);
    }
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [sortMenuOpen]);

  // Load comments with server-side sort and pagination
  const loadComments = useCallback(async () => {
    if (!videoId) return;
    setIsLoading(true);
    setError(null);
    try {
      const res = await commentService.getByVideo(videoId, { sort, page: 1, limit: 30 });
      if (res.data?.success) {
        setComments(res.data.data?.comments || []);
        setPagination(res.data.data?.pagination || null);
      }
    } catch (err) {
      setError(err.response?.data?.message || 'Failed to load comments');
    } finally {
      setIsLoading(false);
    }
  }, [videoId, sort]);

  useEffect(() => {
    loadComments();
  }, [loadComments]);

  // Load more comments
  const handleLoadMore = async () => {
    if (!pagination?.hasNext || isLoadingMore) return;
    setIsLoadingMore(true);
    try {
      const nextPage = (pagination.page || 1) + 1;
      const res = await commentService.getByVideo(videoId, { sort, page: nextPage, limit: 30 });
      if (res.data?.success) {
        setComments((prev) => [...prev, ...(res.data.data?.comments || [])]);
        setPagination(res.data.data?.pagination || null);
      }
    } catch (err) {
      console.warn('Failed to load more comments:', err);
    } finally {
      setIsLoadingMore(false);
    }
  };

  // Textarea change with @mention detection
  const handleCommentChange = (e) => {
    const val = e.target.value;
    setNewCommentText(val);

    const cursorPos = e.target.selectionStart;
    const textBefore = val.slice(0, cursorPos);
    const match = textBefore.match(/@([a-zA-Z0-9_.-]*)$/);
    if (match) {
      setMentionQuery(match[1]);
    } else {
      setMentionQuery(null);
    }
  };

  // Select mention from dropdown
  const handleSelectMention = (u) => {
    if (!textareaRef.current) return;
    const cursorPos = textareaRef.current.selectionStart;
    const textBefore = newCommentText.slice(0, cursorPos);
    const atIndex = textBefore.lastIndexOf('@');
    const textAfter = newCommentText.slice(cursorPos);
    const updated = newCommentText.slice(0, atIndex) + `@${u.username} ` + textAfter;
    setNewCommentText(updated);
    setMentionQuery(null);
    setTimeout(() => {
      if (textareaRef.current) {
        const nextCursor = atIndex + u.username.length + 2;
        textareaRef.current.focus();
        textareaRef.current.setSelectionRange(nextCursor, nextCursor);
      }
    }, 0);
  };

  // Submit top-level comment
  const handleAddComment = async (e) => {
    e.preventDefault();
    if (!newCommentText.trim() || isSubmitting || cooldownSeconds > 0) return;

    setIsSubmitting(true);
    setRateLimitNotice(null);
    try {
      const payload = {
        content: newCommentText.trim(),
        location: newLocation.trim() || undefined,
      };

      if (captchaChallenge && captchaAnswer.trim()) {
        payload.captchaToken = captchaAnswer.trim();
        payload.challengeId = captchaChallenge.challengeId;
      }

      const res = await commentService.add(videoId, payload);
      if (res.data?.success) {
        const createdComment = res.data.data?.comment;
        setComments((prev) => [createdComment, ...prev]);
        setNewCommentText('');
        setNewLocation('');
        setShowLocationInput(false);
        setMentionQuery(null);
        setCaptchaChallenge(null);
        setCaptchaAnswer('');

        if (res.data.data?.isHeldForReview) {
          setHeldNotice('Your comment has been submitted and is currently held for moderation review.');
          setTimeout(() => setHeldNotice(null), 8000);
        }
      }
    } catch (err) {
      const data = err.response?.data;
      const msg = data?.message || 'Failed to post comment';

      if (data?.retryAfterSeconds) {
        setCooldownSeconds(data.retryAfterSeconds);
        setRateLimitNotice(msg);
      } else if (err.response?.status === 429) {
        setCooldownSeconds(5);
        setRateLimitNotice(msg);
      }

      if (data?.captchaRequired) {
        try {
          const chRes = await commentService.getCaptchaChallenge();
          if (chRes.data?.success) {
            setCaptchaChallenge(chRes.data.data);
          }
        } catch (cErr) {
          console.error('Failed to load CAPTCHA challenge:', cErr);
        }
      }

      if (!data?.retryAfterSeconds && !data?.captchaRequired) {
        alert(msg);
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  const activeSortLabel = SORT_OPTIONS.find((s) => s.key === sort)?.label || 'Most Relevant';

  return (
    <div className="flex flex-col gap-6 pt-4">
      {/* Header & Sort */}
      <div className="flex items-center justify-between pb-2 border-b border-sv-border/60">
        <div className="flex items-center gap-2">
          <MessageSquare className="w-5 h-5 text-[#FF3038]" />
          <h3 className="text-base font-bold text-sv-text">
            <span>Comments</span>
            <span className="text-xs font-normal text-sv-text-subtle ml-2">
              ({pagination?.total ?? comments.length ?? totalComments})
            </span>
          </h3>
        </div>

        {/* Sort selector dropdown */}
        <div className="relative" ref={sortMenuRef}>
          <button
            type="button"
            onClick={() => setSortMenuOpen((prev) => !prev)}
            className="flex items-center gap-2 px-3 py-1.5 rounded-xl bg-sv-card border border-sv-border text-xs font-medium text-sv-text hover:border-[#FF3038] transition-colors"
            aria-label="Sort comments"
          >
            <ArrowUpDown className="w-3.5 h-3.5 text-[#FF3038]" />
            <span>{activeSortLabel}</span>
            <ChevronDown className="w-3 h-3 text-sv-text-muted" />
          </button>

          {sortMenuOpen && (
            <div className="absolute right-0 top-full mt-1.5 w-44 bg-sv-elevated border border-sv-border rounded-xl p-1 shadow-2xl z-40 flex flex-col gap-0.5 backdrop-blur-xl animate-fade-in">
              {SORT_OPTIONS.map((opt) => (
                <button
                  key={opt.key}
                  type="button"
                  onClick={() => {
                    setSort(opt.key);
                    setSortMenuOpen(false);
                  }}
                  className={`w-full px-3 py-1.5 text-xs text-left rounded-lg transition-colors ${
                    sort === opt.key
                      ? 'bg-[#FF3038]/10 text-[#FF3038] font-bold'
                      : 'text-sv-text-secondary hover:text-sv-text hover:bg-sv-subtle font-medium'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Notices: Held for review, rate limit cooldown, account restriction */}
      {heldNotice && (
        <div className="flex items-center gap-2 p-3 bg-amber-500/10 border border-amber-500/20 text-amber-700 dark:text-amber-300 rounded-xl text-xs animate-fade-in">
          <AlertTriangle className="w-4 h-4 shrink-0 text-amber-500 dark:text-amber-400" />
          <span>{heldNotice}</span>
        </div>
      )}

      {cooldownSeconds > 0 && (
        <div className="flex items-center gap-2 p-3 bg-amber-500/10 border border-amber-500/20 text-amber-700 dark:text-amber-300 rounded-xl text-xs animate-fade-in">
          <Clock className="w-4 h-4 shrink-0 text-amber-500 dark:text-amber-400" />
          <span>
            {rateLimitNotice || 'Rapid posting detected.'} Please wait{' '}
            <strong className="text-sv-text font-mono">{cooldownSeconds}s</strong> before posting another comment.
          </span>
        </div>
      )}

      {user?.isCommentRestricted && (
        <div className="flex items-center gap-2 p-3 bg-red-500/10 border border-red-500/20 text-red-700 dark:text-red-300 rounded-xl text-xs animate-fade-in">
          <ShieldAlert className="w-4 h-4 shrink-0 text-red-500 dark:text-red-400" />
          <span>Your account is temporarily restricted from posting comments due to community policy violations.</span>
        </div>
      )}

      {/* Add Comment Input Form */}
      {isAuthenticated ? (
        <form onSubmit={handleAddComment} className="flex items-start gap-3">
          <Avatar
            src={user?.avatar?.url || user?.avatar}
            name={user?.displayName || user?.username}
            size="md"
          />
          <div className="flex-1 flex flex-col gap-2 relative">
            {/* Mention autocomplete dropdown */}
            {mentionQuery !== null && (
              <MentionDropdown
                query={mentionQuery}
                onSelect={handleSelectMention}
                onClose={() => setMentionQuery(null)}
              />
            )}

            <textarea
              ref={textareaRef}
              rows={2}
              value={newCommentText}
              onChange={handleCommentChange}
              placeholder="Add a comment... (Type @ to mention creators)"
              maxLength={2000}
              disabled={Boolean(user?.isCommentRestricted || cooldownSeconds > 0)}
              className="w-full bg-sv-input border border-sv-border rounded-2xl p-3 text-sm text-sv-text placeholder-sv-text-subtle outline-none focus:border-[#FF3038] focus:ring-1 focus:ring-[#FF3038] transition-all resize-none disabled:opacity-50 disabled:cursor-not-allowed"
            />

            {/* Layered CAPTCHA Challenge Box */}
            {captchaChallenge && (
              <div className="p-3 bg-sv-surface-secondary border border-[#FF3038]/40 rounded-xl flex flex-col gap-2 animate-fade-in text-xs">
                <div className="flex items-center justify-between text-sv-text font-semibold">
                  <span className="flex items-center gap-1.5 text-sv-text-secondary">
                    <ShieldAlert className="w-4 h-4 text-[#FF3038]" />
                    <span>Security Verification</span>
                  </span>
                  <span className="text-[10px] text-sv-text-muted">Layered Spam Protection</span>
                </div>
                <p className="text-sv-text-secondary font-medium">{captchaChallenge.question}</p>
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    value={captchaAnswer}
                    onChange={(e) => setCaptchaAnswer(e.target.value)}
                    placeholder="Enter answer"
                    className="w-28 bg-sv-input border border-sv-border rounded-lg px-2.5 py-1 text-xs text-sv-text outline-none focus:border-[#FF3038]"
                  />
                  <span className="text-[10px] text-sv-text-subtle">Solve challenge to post your comment</span>
                </div>
              </div>
            )}

            {/* Optional Location Input Toggle */}
            {showLocationInput && (
              <div className="flex items-center gap-2 px-3 py-1.5 bg-sv-input border border-sv-border rounded-xl text-xs text-sv-text">
                <MapPin className="w-3.5 h-3.5 text-[#FF3038]" />
                <input
                  type="text"
                  value={newLocation}
                  onChange={(e) => setNewLocation(e.target.value)}
                  placeholder="Your location (optional, e.g. Tokyo, JP)"
                  maxLength={100}
                  className="w-full bg-transparent outline-none placeholder-sv-text-subtle text-xs"
                />
                <button
                  type="button"
                  onClick={() => {
                    setNewLocation('');
                    setShowLocationInput(false);
                  }}
                  className="text-sv-text-subtle hover:text-sv-text"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}

            {(newCommentText.trim() || showLocationInput) && (
              <div className="flex items-center justify-between pt-1">
                {/* Add Location button */}
                <div className="flex items-center gap-2">
                  {!showLocationInput && (
                    <button
                      type="button"
                      onClick={() => setShowLocationInput(true)}
                      className="flex items-center gap-1.5 text-xs text-sv-text-muted hover:text-sv-text transition-colors px-2.5 py-1 rounded-lg hover:bg-sv-subtle"
                    >
                      <MapPin className="w-3.5 h-3.5 text-[#FF3038]" />
                      <span>Add location</span>
                    </button>
                  )}
                  <span className="text-[11px] text-sv-text-subtle">
                    {2000 - newCommentText.length} characters left
                  </span>
                </div>

                <div className="flex items-center gap-2">
                  <Button
                    variant="ghost"
                    size="xs"
                    onClick={() => {
                      setNewCommentText('');
                      setNewLocation('');
                      setShowLocationInput(false);
                      setMentionQuery(null);
                    }}
                  >
                    Cancel
                  </Button>
                  <Button
                    variant="primary"
                    size="xs"
                    type="submit"
                    isLoading={isSubmitting}
                    disabled={!newCommentText.trim()}
                  >
                    Comment
                  </Button>
                </div>
              </div>
            )}
          </div>
        </form>
      ) : (
        <div className="p-4 rounded-2xl bg-sv-card border border-sv-border text-center text-xs text-sv-text-muted">
          <span>Please </span>
          <a href="/login" className="text-[#FF3038] font-semibold hover:underline">
            sign in
          </a>
          <span> to participate in the conversation.</span>
        </div>
      )}

      {/* Comments List */}
      {isLoading ? (
        <div className="flex justify-center py-8">
          <Loader2 className="w-6 h-6 text-[#FF3038] animate-spin" />
        </div>
      ) : error ? (
        <div className="py-6 text-center text-xs text-red-600 dark:text-red-400">{error}</div>
      ) : comments.length === 0 ? (
        <div className="py-12 text-center text-xs text-sv-text-subtle">
          No comments yet. Be the first to share your thoughts!
        </div>
      ) : (
        <div className="flex flex-col gap-5">
          {comments.map((comment) => (
            <CommentItem
              key={comment._id}
              comment={comment}
              videoId={videoId}
              videoOwnerId={videoOwnerId}
              currentUserId={user?._id}
              userPreferredLanguage={user?.preferredLanguage || 'en'}
              onCommentDeleted={(id, hasReplies) => {
                if (hasReplies) {
                  setComments((prev) =>
                    prev.map((c) =>
                      c._id === id
                        ? { ...c, isDeleted: true, content: '[This comment has been deleted]' }
                        : c
                    )
                  );
                } else {
                  setComments((prev) => prev.filter((c) => c._id !== id));
                }
              }}
              onCommentUpdated={(updated) =>
                setComments((prev) =>
                  prev.map((c) => (c._id === updated._id ? { ...c, ...updated } : c))
                )
              }
              onCommentPinned={(pinnedId, isPinned) =>
                setComments((prev) =>
                  prev.map((c) => ({
                    ...c,
                    isPinned: c._id === pinnedId ? isPinned : false,
                  }))
                )
              }
            />
          ))}

          {/* Load More Button */}
          {pagination?.hasNext && (
            <div className="flex justify-center pt-2">
              <Button
                variant="outline"
                size="sm"
                onClick={handleLoadMore}
                isLoading={isLoadingMore}
                className="text-xs"
              >
                Load more comments
              </Button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// ─── Individual Comment Item Component ────────────────────────
function CommentItem({
  comment,
  videoId,
  videoOwnerId,
  currentUserId,
  userPreferredLanguage = 'en',
  onCommentDeleted,
  onCommentUpdated,
  onCommentPinned,
}) {
  const [replies, setReplies] = useState([]);
  const [repliesOpen, setRepliesOpen] = useState(false);
  const [loadingReplies, setLoadingReplies] = useState(false);
  const [replyInputOpen, setReplyInputOpen] = useState(false);
  const [replyText, setReplyText] = useState('');
  const [replyLocation, setReplyLocation] = useState('');
  const [showReplyLocation, setShowReplyLocation] = useState(false);
  const [isSubmittingReply, setIsSubmittingReply] = useState(false);
  const [replyMentionQuery, setReplyMentionQuery] = useState(null);
  const replyInputRef = useRef(null);

  // Edit state
  const [isEditing, setIsEditing] = useState(false);
  const [editText, setEditText] = useState(comment.content || '');
  const [editLocation, setEditLocation] = useState(comment.location || '');
  const [editMentionQuery, setEditMentionQuery] = useState(null);
  const [isSubmittingEdit, setIsSubmittingEdit] = useState(false);
  const [editError, setEditError] = useState(null);
  const editInputRef = useRef(null);

  // Menu and Modals
  const [menuOpen, setMenuOpen] = useState(false);
  const [isReportModalOpen, setIsReportModalOpen] = useState(false);
  const [isDeleteModalOpen, setIsDeleteModalOpen] = useState(false);
  const [isHistoryModalOpen, setIsHistoryModalOpen] = useState(false);
  const menuRef = useRef(null);

  // Reaction state with initial sync from server response
  const [likes, setLikes] = useState(comment.likeCount || 0);
  const [dislikes, setDislikes] = useState(comment.dislikeCount || 0);
  const [myReaction, setMyReaction] = useState(
    comment.myReaction || (comment.isLiked ? 'like' : comment.isDisliked ? 'dislike' : null)
  );

  // ─── Translation State ────────────────────────────────────────
  const initialTargetLang =
    userPreferredLanguage && userPreferredLanguage !== comment.originalLanguage
      ? userPreferredLanguage
      : comment.originalLanguage === 'ta'
      ? 'en'
      : 'ta';
  const [targetLang, setTargetLang] = useState(initialTargetLang);
  const [isTranslating, setIsTranslating] = useState(false);
  const [translationData, setTranslationData] = useState(null);
  const [showTranslation, setShowTranslation] = useState(false);
  const [translationError, setTranslationError] = useState(null);

  useEffect(() => {
    setLikes(comment.likeCount || 0);
    setDislikes(comment.dislikeCount || 0);
    setMyReaction(
      comment.myReaction || (comment.isLiked ? 'like' : comment.isDisliked ? 'dislike' : null)
    );
    // Invalidate local translation if comment was edited
    setTranslationData(null);
    setShowTranslation(false);
  }, [comment.likeCount, comment.dislikeCount, comment.myReaction, comment.isLiked, comment.isDisliked, comment.editVersion]);

  const { user } = useAuthStore();
  const author = comment.author || comment.user || {};
  const isAuthor = currentUserId && String(author._id) === String(currentUserId);
  const isVideoOwner = currentUserId && String(videoOwnerId) === String(currentUserId);
  const isAdmin = user?.role === 'admin';

  // 15-Minute Windows
  const editWindowMs = 15 * 60 * 1000;
  const elapsedMs = Date.now() - new Date(comment.createdAt).getTime();
  const isWithinEditWindow = elapsedMs <= editWindowMs;
  const isWithinDeleteWindow = elapsedMs <= editWindowMs;

  const canEdit = !comment.isDeleted && isAuthor && isWithinEditWindow;
  const canDelete = !comment.isDeleted && ((isAuthor && isWithinDeleteWindow) || isVideoOwner || isAdmin);
  const canReport = Boolean(currentUserId && !isAuthor && !comment.isDeleted);
  const canViewHistory = Boolean((isAuthor || isVideoOwner || isAdmin) && comment.isEdited);
  const canShowMenu = canDelete || canEdit || isVideoOwner || canReport || canViewHistory;

  // Close dropdown on outside click
  useEffect(() => {
    const handleOutsideClick = (e) => {
      if (menuRef.current && !menuRef.current.contains(e.target)) {
        setMenuOpen(false);
      }
    };
    if (menuOpen) {
      document.addEventListener('mousedown', handleOutsideClick);
    }
    return () => document.removeEventListener('mousedown', handleOutsideClick);
  }, [menuOpen]);

  // Handle Translation
  const handleTranslate = async (overrideTargetLang) => {
    const langToUse = overrideTargetLang || targetLang;
    setIsTranslating(true);
    setTranslationError(null);

    try {
      const res = await commentService.translate(comment._id, langToUse);
      if (res.data?.success) {
        setTranslationData(res.data.data);
        setShowTranslation(true);
      }
    } catch (err) {
      setTranslationError(err.response?.data?.message || 'Translation failed. Please try again.');
    } finally {
      setIsTranslating(false);
    }
  };

  const toggleTranslationView = () => {
    setShowTranslation((prev) => !prev);
  };

  // Toggle Reactions with Optimistic Updates
  const handleReaction = async (type) => {
    if (!currentUserId) {
      alert('Please sign in to react to comments.');
      return;
    }

    const prevReaction = myReaction;
    const prevLikes = likes;
    const prevDislikes = dislikes;

    if (prevReaction === type) {
      setMyReaction(null);
      if (type === 'like') setLikes((l) => Math.max(0, l - 1));
      else setDislikes((d) => Math.max(0, d - 1));
    } else if (prevReaction) {
      setMyReaction(type);
      if (type === 'like') {
        setLikes((l) => l + 1);
        setDislikes((d) => Math.max(0, d - 1));
      } else {
        setLikes((l) => Math.max(0, l - 1));
        setDislikes((d) => d + 1);
      }
    } else {
      setMyReaction(type);
      if (type === 'like') setLikes((l) => l + 1);
      else setDislikes((d) => d + 1);
    }

    try {
      const res = await likeService.toggle('comment', comment._id, type);
      if (res.data?.success) {
        setLikes(res.data.data.likeCount);
        setDislikes(res.data.data.dislikeCount);
        const isLiked = Boolean(res.data.data.liked ?? res.data.data.isLiked);
        const isDisliked = Boolean(res.data.data.disliked ?? res.data.data.isDisliked);
        setMyReaction(isLiked ? 'like' : isDisliked ? 'dislike' : null);
      }
    } catch (err) {
      console.warn('Comment reaction error:', err.message);
      setMyReaction(prevReaction);
      setLikes(prevLikes);
      setDislikes(prevDislikes);
    }
  };

  // Toggle Pin (Video owner only)
  const handlePin = async () => {
    try {
      const res = await commentService.pin(comment._id);
      if (res.data?.success) {
        onCommentPinned(comment._id, res.data.data.isPinned);
        setMenuOpen(false);
      }
    } catch (err) {
      alert(err.response?.data?.message || 'Failed to toggle pin');
    }
  };

  // Delete Comment confirmed
  const handleConfirmDelete = async () => {
    try {
      await commentService.delete(comment._id);
      setIsDeleteModalOpen(false);
      const hasReplies = (comment.replyCount || 0) > 0 || replies.length > 0;
      onCommentDeleted(comment._id, hasReplies);
    } catch (err) {
      alert(err.response?.data?.message || 'Failed to delete comment');
    }
  };

  // Update Comment
  const handleUpdate = async (e) => {
    e.preventDefault();
    if (!editText.trim() || isSubmittingEdit) return;

    setIsSubmittingEdit(true);
    setEditError(null);
    try {
      const res = await commentService.update(comment._id, {
        content: editText.trim(),
        location: editLocation.trim(),
        editVersion: comment.editVersion,
      });
      if (res.data?.success) {
        onCommentUpdated(res.data.data.comment);
        setIsEditing(false);
        setEditMentionQuery(null);
        setTranslationData(null);
        setShowTranslation(false);
      }
    } catch (err) {
      const msg = err.response?.data?.message || 'Failed to update comment';
      setEditError(msg);
    } finally {
      setIsSubmittingEdit(false);
    }
  };

  // Load Threaded Replies
  const toggleReplies = async () => {
    if (repliesOpen) {
      setRepliesOpen(false);
      return;
    }
    setRepliesOpen(true);
    if (replies.length === 0) {
      setLoadingReplies(true);
      try {
        const res = await commentService.getReplies(comment._id);
        if (res.data?.success) {
          setReplies(res.data.data.replies || []);
        }
      } catch (err) {
        console.warn('Failed to load replies:', err.message);
      } finally {
        setLoadingReplies(false);
      }
    }
  };

  // Open reply box for a specific user mention
  const handleReplyToUser = (targetUsername) => {
    setReplyInputOpen(true);
    if (targetUsername) {
      setReplyText(`@${targetUsername} `);
    }
    setTimeout(() => {
      replyInputRef.current?.focus();
    }, 50);
  };

  // Submit Reply
  const handleSendReply = async (e) => {
    e.preventDefault();
    if (!replyText.trim() || isSubmittingReply) return;
    setIsSubmittingReply(true);
    try {
      const res = await commentService.add(videoId, {
        content: replyText.trim(),
        parentComment: comment._id,
        location: replyLocation.trim() || undefined,
      });
      if (res.data?.success) {
        setReplies((prev) => [...prev, res.data.data.comment]);
        setReplyText('');
        setReplyLocation('');
        setShowReplyLocation(false);
        setReplyInputOpen(false);
        setRepliesOpen(true);
        setReplyMentionQuery(null);
      }
    } catch (err) {
      alert(err.response?.data?.message || 'Failed to post reply');
    } finally {
      setIsSubmittingReply(false);
    }
  };

  // Reply mention autocomplete
  const handleReplyTextChange = (e) => {
    const val = e.target.value;
    setReplyText(val);
    const cursorPos = e.target.selectionStart;
    const textBefore = val.slice(0, cursorPos);
    const match = textBefore.match(/@([a-zA-Z0-9_.-]*)$/);
    if (match) {
      setReplyMentionQuery(match[1]);
    } else {
      setReplyMentionQuery(null);
    }
  };

  const handleSelectReplyMention = (u) => {
    if (!replyInputRef.current) return;
    const cursorPos = replyInputRef.current.selectionStart;
    const textBefore = replyText.slice(0, cursorPos);
    const atIndex = textBefore.lastIndexOf('@');
    const textAfter = replyText.slice(cursorPos);
    const updated = replyText.slice(0, atIndex) + `@${u.username} ` + textAfter;
    setReplyText(updated);
    setReplyMentionQuery(null);
    setTimeout(() => {
      if (replyInputRef.current) {
        const nextPos = atIndex + u.username.length + 2;
        replyInputRef.current.focus();
        replyInputRef.current.setSelectionRange(nextPos, nextPos);
      }
    }, 0);
  };

  // Edit mention autocomplete
  const handleEditTextChange = (e) => {
    const val = e.target.value;
    setEditText(val);
    const cursorPos = e.target.selectionStart;
    const textBefore = val.slice(0, cursorPos);
    const match = textBefore.match(/@([a-zA-Z0-9_.-]*)$/);
    if (match) {
      setEditMentionQuery(match[1]);
    } else {
      setEditMentionQuery(null);
    }
  };

  const handleSelectEditMention = (u) => {
    if (!editInputRef.current) return;
    const cursorPos = editInputRef.current.selectionStart;
    const textBefore = editText.slice(0, cursorPos);
    const atIndex = textBefore.lastIndexOf('@');
    const textAfter = editText.slice(cursorPos);
    const updated = editText.slice(0, atIndex) + `@${u.username} ` + textAfter;
    setEditText(updated);
    setEditMentionQuery(null);
    setTimeout(() => {
      if (editInputRef.current) {
        const nextPos = atIndex + u.username.length + 2;
        editInputRef.current.focus();
        editInputRef.current.setSelectionRange(nextPos, nextPos);
      }
    }, 0);
  };

  return (
    <div className="flex gap-3 group/comment select-none">
      <Avatar
        src={!comment.isDeleted ? (author.avatar?.url || author.avatar) : ''}
        name={!comment.isDeleted ? (author.displayName || author.username) : 'D'}
        size="sm"
        className={comment.isDeleted ? 'opacity-40 grayscale' : ''}
      />

      <div className="flex-1 flex flex-col gap-1 min-w-0">
        {/* Author Header Row */}
        <div className="flex items-center justify-between">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            {!comment.isDeleted ? (
              <>
                <span className="font-semibold text-sv-text">
                  {author.displayName || author.username}
                </span>
                {author.username && (
                  <span className="text-[11px] text-sv-text-subtle font-normal">
                    @{author.username}
                  </span>
                )}
                {String(videoOwnerId) === String(author._id) && (
                  <span className="px-1.5 py-0.2 bg-[#FF3038]/15 text-[#FF3038] text-[10px] font-bold rounded">
                    Creator
                  </span>
                )}
                {comment.location && (
                  <span className="inline-flex items-center gap-1 text-[11px] text-sv-text-muted bg-sv-subtle px-2 py-0.5 rounded-full border border-sv-border">
                    <MapPin className="w-3 h-3 text-[#FF3038]" />
                    <span>{comment.location}</span>
                  </span>
                )}
                <span className="text-sv-text-subtle text-[11px]" title={new Date(comment.createdAt).toLocaleString()}>
                  {formatTimeAgo(comment.createdAt)}
                </span>
                {comment.isEdited && (
                  <span
                    className="text-sv-text-subtle text-[10px] cursor-help"
                    title={comment.editedAt ? `Edited ${formatTimeAgo(comment.editedAt)}` : 'Edited'}
                  >
                    (edited)
                  </span>
                )}
                {comment.isPinned && (
                  <span className="flex items-center gap-1 text-[10px] font-bold text-[#FF3038] bg-[#FF3038]/10 px-2 py-0.5 rounded-full">
                    <Pin className="w-3 h-3 fill-current" />
                    Pinned by creator
                  </span>
                )}
                {comment.isHeldForReview && (
                  <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-amber-700 dark:text-amber-400 bg-amber-500/15 border border-amber-500/25 px-2 py-0.5 rounded-full">
                    <AlertTriangle className="w-2.5 h-2.5" />
                    Pending Review
                  </span>
                )}
              </>
            ) : (
              <span className="text-sv-text-subtle text-xs italic">[Deleted Comment]</span>
            )}
          </div>

          {/* Action Menu (Only if not deleted and permissions allow) */}
          {canShowMenu && !comment.isDeleted && (
            <div className="relative" ref={menuRef}>
              <button
                type="button"
                onClick={() => setMenuOpen((prev) => !prev)}
                className="p-1 rounded-lg text-sv-text-subtle hover:text-sv-text opacity-0 group-hover/comment:opacity-100 transition-opacity"
                aria-label="Comment options"
              >
                <MoreVertical className="w-3.5 h-3.5" />
              </button>

              {menuOpen && (
                <div className="absolute right-0 top-6 w-44 bg-sv-elevated border border-sv-border rounded-xl p-1 shadow-2xl z-20 flex flex-col gap-0.5 animate-fade-in backdrop-blur-md">
                  {isVideoOwner && (
                    <button
                      type="button"
                      onClick={handlePin}
                      className="px-2.5 py-1.5 text-xs text-left font-medium text-sv-text-secondary hover:text-sv-text hover:bg-sv-subtle rounded-lg flex items-center gap-2"
                    >
                      <Pin className="w-3 h-3 text-[#FF3038]" />
                      <span>{comment.isPinned ? 'Unpin' : 'Pin comment'}</span>
                    </button>
                  )}
                  {canEdit && (
                    <button
                      type="button"
                      onClick={() => {
                        setIsEditing(true);
                        setEditText(comment.content);
                        setEditLocation(comment.location || '');
                        setMenuOpen(false);
                      }}
                      className="px-2.5 py-1.5 text-xs text-left font-medium text-sv-text-secondary hover:text-sv-text hover:bg-sv-subtle rounded-lg flex items-center gap-2"
                    >
                      <Edit2 className="w-3 h-3 text-sv-text-muted" />
                      <span>Edit (15m window)</span>
                    </button>
                  )}
                  {canDelete && (
                    <button
                      type="button"
                      onClick={() => {
                        setMenuOpen(false);
                        setIsDeleteModalOpen(true);
                      }}
                      className="px-2.5 py-1.5 text-xs text-left font-medium text-red-600 dark:text-red-400 hover:bg-red-500/10 rounded-lg flex items-center gap-2"
                    >
                      <Trash2 className="w-3 h-3" />
                      <span>Delete</span>
                    </button>
                  )}
                  {canViewHistory && (
                    <button
                      type="button"
                      onClick={() => {
                        setMenuOpen(false);
                        setIsHistoryModalOpen(true);
                      }}
                      className="px-2.5 py-1.5 text-xs text-left font-medium text-sv-text-secondary hover:text-sv-text hover:bg-sv-subtle rounded-lg flex items-center gap-2"
                    >
                      <History className="w-3 h-3 text-sv-text-muted" />
                      <span>Edit history</span>
                    </button>
                  )}
                  {canReport && (
                    <button
                      type="button"
                      onClick={() => {
                        setMenuOpen(false);
                        setIsReportModalOpen(true);
                      }}
                      className="px-2.5 py-1.5 text-xs text-left font-medium text-sv-text-muted hover:text-red-500 hover:bg-sv-subtle rounded-lg flex items-center gap-2"
                    >
                      <Flag className="w-3 h-3" />
                      <span>Report</span>
                    </button>
                  )}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Comment Body / Inline Edit Form */}
        {comment.isDeleted ? (
          <p className="text-xs text-sv-text-subtle italic py-1">[This comment has been deleted]</p>
        ) : isEditing ? (
          <form onSubmit={handleUpdate} className="flex flex-col gap-2 mt-1 relative">
            {editMentionQuery !== null && (
              <MentionDropdown
                query={editMentionQuery}
                onSelect={handleSelectEditMention}
                onClose={() => setEditMentionQuery(null)}
              />
            )}
            <textarea
              ref={editInputRef}
              rows={2}
              value={editText}
              onChange={handleEditTextChange}
              maxLength={2000}
              className="w-full bg-sv-input border border-sv-border rounded-xl p-2.5 text-xs text-sv-text outline-none focus:border-[#FF3038]"
            />
            {/* Optional Location field in edit mode */}
            <div className="flex items-center gap-2 px-2.5 py-1 bg-sv-input border border-sv-border rounded-lg text-xs text-sv-text">
              <MapPin className="w-3 h-3 text-[#FF3038]" />
              <input
                type="text"
                value={editLocation}
                onChange={(e) => setEditLocation(e.target.value)}
                placeholder="Location (optional)"
                maxLength={100}
                className="w-full bg-transparent outline-none placeholder-sv-text-subtle text-xs"
              />
            </div>

            {editError && (
              <div className="text-[11px] text-red-600 dark:text-red-400 bg-red-500/10 border border-red-500/20 px-2.5 py-1 rounded-lg">
                {editError}
              </div>
            )}

            <div className="flex items-center justify-between">
              <span className="text-[10px] text-sv-text-subtle">
                {2000 - editText.length} chars left
              </span>
              <div className="flex items-center gap-2">
                <Button variant="ghost" size="xs" onClick={() => setIsEditing(false)}>
                  Cancel
                </Button>
                <Button variant="primary" size="xs" type="submit" isLoading={isSubmittingEdit}>
                  Save
                </Button>
              </div>
            </div>
          </form>
        ) : (
          <FormattedCommentText content={comment.content} />
        )}

        {/* Translation Output Card (Displayed below original text) */}
        {!comment.isDeleted && translationData && (
          <div className="mt-1.5 p-2.5 rounded-xl bg-sv-surface-secondary border border-sv-border flex flex-col gap-1.5 animate-fade-in">
            <div className="flex items-center justify-between text-[11px] text-sv-text-muted border-b border-sv-border/60 pb-1">
              <span className="flex items-center gap-1.5 text-sv-text-secondary font-medium">
                <Languages className="w-3.5 h-3.5 text-[#FF3038]" />
                <span>
                  Translated to{' '}
                  <strong className="text-sv-text">
                    {TRANSLATION_LANGUAGES[translationData.targetLanguage] || translationData.targetLanguage}
                  </strong>
                </span>
                {translationData.fromCache && (
                  <span className="text-[9px] text-sv-text-subtle bg-sv-subtle px-1.5 py-0.2 rounded font-normal">
                    cached
                  </span>
                )}
              </span>
              <button
                type="button"
                onClick={toggleTranslationView}
                className="text-[#FF3038] hover:underline font-semibold text-[11px]"
              >
                {showTranslation ? 'Show original' : 'See translation'}
              </button>
            </div>

            <div className="text-xs text-sv-text">
              {showTranslation ? (
                <FormattedCommentText content={translationData.translatedText} />
              ) : (
                <FormattedCommentText content={comment.content} />
              )}
            </div>
          </div>
        )}

        {/* Translation Error Banner with Retry */}
        {!comment.isDeleted && translationError && (
          <div className="flex items-center justify-between gap-2 text-[11px] text-red-600 dark:text-red-400 bg-red-500/10 border border-red-500/20 px-2.5 py-1 rounded-lg mt-1">
            <span>{translationError}</span>
            <button
              type="button"
              onClick={() => handleTranslate()}
              className="text-[#FF3038] underline font-semibold hover:text-[#ff6b6b] shrink-0"
            >
              Retry
            </button>
          </div>
        )}

        {/* Reaction, Reply and Translation Bar (Only for active comments) */}
        {!comment.isDeleted && (
          <div className="flex flex-wrap items-center gap-4 text-xs text-sv-text-muted pt-1">
            <button
              type="button"
              onClick={() => handleReaction('like')}
              className={`flex items-center gap-1.5 transition-colors p-1 rounded-lg hover:text-sv-text hover:bg-sv-subtle ${
                myReaction === 'like' ? 'text-[#FF3038] font-bold' : ''
              }`}
              title="Like comment"
            >
              <ThumbsUp className={`w-3.5 h-3.5 ${myReaction === 'like' ? 'fill-current' : ''}`} />
              {likes > 0 && <span>{likes}</span>}
            </button>

            <button
              type="button"
              onClick={() => handleReaction('dislike')}
              className={`flex items-center gap-1.5 transition-colors p-1 rounded-lg hover:text-sv-text hover:bg-sv-subtle ${
                myReaction === 'dislike' ? 'text-[#FF3038] font-bold' : ''
              }`}
              title="Dislike comment"
            >
              <ThumbsDown className={`w-3.5 h-3.5 ${myReaction === 'dislike' ? 'fill-current' : ''}`} />
            </button>

            {currentUserId && (
              <button
                type="button"
                onClick={() => handleReplyToUser(null)}
                className="flex items-center gap-1 hover:text-sv-text transition-colors font-medium text-[11px] p-1 rounded-lg hover:bg-sv-subtle"
              >
                <ReplyIcon className="w-3 h-3 text-sv-text-muted" />
                <span>Reply</span>
              </button>
            )}

            {/* Translation Control */}
            <div className="flex items-center gap-1 ml-auto sm:ml-0 bg-sv-surface-secondary border border-sv-border rounded-lg px-1.5 py-0.5">
              <button
                type="button"
                onClick={() => {
                  if (translationData) {
                    toggleTranslationView();
                  } else {
                    handleTranslate();
                  }
                }}
                disabled={isTranslating}
                className="flex items-center gap-1 text-[11px] text-sv-text-muted hover:text-sv-text transition-colors"
                title="Translate comment"
              >
                {isTranslating ? (
                  <Loader2 className="w-3 h-3 animate-spin text-[#FF3038]" />
                ) : (
                  <Languages className="w-3 h-3 text-[#FF3038]" />
                )}
                <span>
                  {isTranslating
                    ? 'Translating...'
                    : translationData
                    ? showTranslation
                      ? 'Original'
                      : 'Translate'
                    : 'Translate'}
                </span>
              </button>

              {/* Language Selector */}
              <select
                value={targetLang}
                onChange={(e) => {
                  const newLang = e.target.value;
                  setTargetLang(newLang);
                  handleTranslate(newLang);
                }}
                disabled={isTranslating}
                className="bg-transparent text-[10px] text-sv-text-muted hover:text-sv-text outline-none cursor-pointer py-0.5 px-1 rounded hover:bg-sv-subtle border-none font-medium"
                title="Select target translation language"
              >
                {Object.entries(TRANSLATION_LANGUAGES).map(([code, name]) => (
                  <option key={code} value={code} className="bg-sv-card text-sv-text">
                    {name}
                  </option>
                ))}
              </select>
            </div>
          </div>
        )}

        {/* Inline Reply Input Form */}
        {replyInputOpen && !comment.isDeleted && (
          <form onSubmit={handleSendReply} className="flex flex-col gap-2 mt-2 relative">
            {replyMentionQuery !== null && (
              <MentionDropdown
                query={replyMentionQuery}
                onSelect={handleSelectReplyMention}
                onClose={() => setReplyMentionQuery(null)}
              />
            )}
            <div className="flex items-center gap-2">
              <input
                ref={replyInputRef}
                type="text"
                value={replyText}
                onChange={handleReplyTextChange}
                placeholder="Write a reply... (Type @ to mention)"
                maxLength={2000}
                className="flex-1 bg-sv-input border border-sv-border rounded-xl px-3 py-1.5 text-xs text-sv-text placeholder-sv-text-subtle outline-none focus:border-[#FF3038]"
              />
              <button
                type="button"
                onClick={() => setShowReplyLocation((prev) => !prev)}
                className="p-1.5 text-sv-text-muted hover:text-sv-text rounded-lg hover:bg-sv-subtle"
                title="Add location to reply"
              >
                <MapPin className="w-3.5 h-3.5 text-[#FF3038]" />
              </button>
              <Button
                variant="ghost"
                size="xs"
                onClick={() => {
                  setReplyInputOpen(false);
                  setReplyText('');
                  setReplyMentionQuery(null);
                }}
              >
                Cancel
              </Button>
              <Button
                variant="primary"
                size="xs"
                type="submit"
                isLoading={isSubmittingReply}
                disabled={!replyText.trim()}
              >
                Reply
              </Button>
            </div>
            {showReplyLocation && (
              <div className="flex items-center gap-2 px-3 py-1 bg-sv-input border border-sv-border rounded-xl text-xs text-sv-text">
                <MapPin className="w-3.5 h-3.5 text-[#FF3038]" />
                <input
                  type="text"
                  value={replyLocation}
                  onChange={(e) => setReplyLocation(e.target.value)}
                  placeholder="Your location (optional)"
                  maxLength={100}
                  className="w-full bg-transparent outline-none placeholder-sv-text-subtle text-xs"
                />
              </div>
            )}
          </form>
        )}

        {/* Threaded Replies Toggle & List (Kept intact even if parent was deleted) */}
        {(comment.replyCount > 0 || replies.length > 0) && (
          <div className="mt-2">
            <button
              type="button"
              onClick={toggleReplies}
              className="flex items-center gap-1.5 text-[11px] font-semibold text-[#FF3038] hover:text-[#ff5252] transition-colors"
            >
              {repliesOpen ? (
                <ChevronUp className="w-3.5 h-3.5" />
              ) : (
                <ChevronDown className="w-3.5 h-3.5" />
              )}
              <span>
                {repliesOpen
                  ? 'Hide replies'
                  : `View ${comment.replyCount || replies.length} ${
                      (comment.replyCount || replies.length) === 1 ? 'reply' : 'replies'
                    }`}
              </span>
            </button>

            {/* Replies List */}
            {repliesOpen && (
              <div className="pl-4 mt-3 border-l-2 border-sv-border flex flex-col gap-3">
                {loadingReplies ? (
                  <div className="py-2">
                    <Loader2 className="w-4 h-4 text-[#FF3038] animate-spin" />
                  </div>
                ) : (
                  replies.map((reply) => (
                    <ReplyItem
                      key={reply._id}
                      reply={reply}
                      currentUserId={currentUserId}
                      userPreferredLanguage={userPreferredLanguage}
                      isVideoOwner={isVideoOwner}
                      isAdmin={isAdmin}
                      onReplyToUser={(authorUsername) => handleReplyToUser(authorUsername)}
                      onReplyDeleted={(replyId) => {
                        setReplies((prev) => prev.filter((r) => r._id !== replyId));
                      }}
                    />
                  ))
                )}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Delete Confirmation Modal */}
      <DeleteConfirmModal
        isOpen={isDeleteModalOpen}
        onClose={() => setIsDeleteModalOpen(false)}
        onConfirm={handleConfirmDelete}
        hasReplies={(comment.replyCount || 0) > 0 || replies.length > 0}
      />

      {/* Edit History Modal */}
      <CommentHistoryModal
        isOpen={isHistoryModalOpen}
        onClose={() => setIsHistoryModalOpen(false)}
        commentId={comment._id}
      />

      {/* Report Modal */}
      <ReportModal
        isOpen={isReportModalOpen}
        onClose={() => setIsReportModalOpen(false)}
        entityType="Comment"
        entityId={comment._id}
        entityTitle={comment.content?.slice(0, 50)}
      />
    </div>
  );
}

// ─── Threaded Reply Item Component ────────────────────────────
function ReplyItem({
  reply,
  currentUserId,
  userPreferredLanguage = 'en',
  isVideoOwner,
  isAdmin,
  onReplyToUser,
  onReplyDeleted,
}) {
  const replyAuthor = reply.author || reply.user || {};
  const isReplyAuthor = currentUserId && String(replyAuthor._id) === String(currentUserId);
  const replyElapsed = Date.now() - new Date(reply.createdAt).getTime();
  const isWithinReplyDelete = replyElapsed <= 15 * 60 * 1000;
  const canDeleteReply = !reply.isDeleted && ((isReplyAuthor && isWithinReplyDelete) || isVideoOwner || isAdmin);

  const [likes, setLikes] = useState(reply.likeCount || 0);
  const [dislikes, setDislikes] = useState(reply.dislikeCount || 0);
  const [myReaction, setMyReaction] = useState(
    reply.myReaction || (reply.isLiked ? 'like' : reply.isDisliked ? 'dislike' : null)
  );

  // Translation state for reply
  const initialTargetLang =
    userPreferredLanguage && userPreferredLanguage !== reply.originalLanguage
      ? userPreferredLanguage
      : reply.originalLanguage === 'ta'
      ? 'en'
      : 'ta';
  const [targetLang, setTargetLang] = useState(initialTargetLang);
  const [isTranslating, setIsTranslating] = useState(false);
  const [translationData, setTranslationData] = useState(null);
  const [showTranslation, setShowTranslation] = useState(false);
  const [translationError, setTranslationError] = useState(null);
  const [isReportModalOpen, setIsReportModalOpen] = useState(false);

  const handleTranslate = async (overrideTargetLang) => {
    const langToUse = overrideTargetLang || targetLang;
    setIsTranslating(true);
    setTranslationError(null);

    try {
      const res = await commentService.translate(reply._id, langToUse);
      if (res.data?.success) {
        setTranslationData(res.data.data);
        setShowTranslation(true);
      }
    } catch (err) {
      setTranslationError(err.response?.data?.message || 'Translation failed.');
    } finally {
      setIsTranslating(false);
    }
  };

  const toggleTranslationView = () => {
    setShowTranslation((prev) => !prev);
  };

  const handleReaction = async (type) => {
    if (!currentUserId) {
      alert('Please sign in to react to replies.');
      return;
    }

    const prevReaction = myReaction;
    const prevLikes = likes;
    const prevDislikes = dislikes;

    if (prevReaction === type) {
      setMyReaction(null);
      if (type === 'like') setLikes((l) => Math.max(0, l - 1));
      else setDislikes((d) => Math.max(0, d - 1));
    } else if (prevReaction) {
      setMyReaction(type);
      if (type === 'like') {
        setLikes((l) => l + 1);
        setDislikes((d) => Math.max(0, d - 1));
      } else {
        setLikes((l) => Math.max(0, l - 1));
        setDislikes((d) => d + 1);
      }
    } else {
      setMyReaction(type);
      if (type === 'like') setLikes((l) => l + 1);
      else setDislikes((d) => d + 1);
    }

    try {
      const res = await likeService.toggle('comment', reply._id, type);
      if (res.data?.success) {
        setLikes(res.data.data.likeCount);
        setDislikes(res.data.data.dislikeCount);
        const isLiked = Boolean(res.data.data.liked ?? res.data.data.isLiked);
        const isDisliked = Boolean(res.data.data.disliked ?? res.data.data.isDisliked);
        setMyReaction(isLiked ? 'like' : isDisliked ? 'dislike' : null);
      }
    } catch (_err) {
      setMyReaction(prevReaction);
      setLikes(prevLikes);
      setDislikes(prevDislikes);
    }
  };

  return (
    <div className="flex gap-2.5 group/reply select-none">
      <Avatar
        src={!reply.isDeleted ? (replyAuthor.avatar?.url || replyAuthor.avatar) : ''}
        name={!reply.isDeleted ? (replyAuthor.displayName || replyAuthor.username) : 'D'}
        size="xs"
      />
      <div className="flex-1 flex flex-col gap-0.5 min-w-0">
        <div className="flex items-center justify-between">
          <div className="flex flex-wrap items-center gap-2 text-[11px]">
            {!reply.isDeleted ? (
              <>
                <span className="font-semibold text-sv-text">
                  {replyAuthor.displayName || replyAuthor.username}
                </span>
                {replyAuthor.username && (
                  <span className="text-[10px] text-sv-text-subtle">
                    @{replyAuthor.username}
                  </span>
                )}
                {reply.location && (
                  <span className="inline-flex items-center gap-0.5 text-[10px] text-sv-text-muted bg-sv-subtle px-1.5 py-0.2 rounded-full">
                    <MapPin className="w-2.5 h-2.5 text-[#FF3038]" />
                    <span>{reply.location}</span>
                  </span>
                )}
                <span className="text-sv-text-subtle text-[10px]">
                  {formatTimeAgo(reply.createdAt)}
                </span>
                {reply.isEdited && (
                  <span className="text-sv-text-subtle text-[9px]">(edited)</span>
                )}
                {reply.isHeldForReview && (
                  <span className="text-amber-700 dark:text-amber-400 text-[9px] bg-amber-500/15 border border-amber-500/25 px-1.5 py-0.2 rounded-full font-semibold">
                    Pending Review
                  </span>
                )}
              </>
            ) : (
              <span className="text-sv-text-subtle text-[10px] italic">[Deleted reply]</span>
            )}
          </div>

          {/* Delete reply button */}
          {canDeleteReply && (
            <button
              type="button"
              onClick={async () => {
                if (!window.confirm('Delete this reply?')) return;
                try {
                  await commentService.delete(reply._id);
                  onReplyDeleted(reply._id);
                } catch (err) {
                  alert(err.response?.data?.message || 'Failed to delete reply');
                }
              }}
              className="opacity-0 group-hover/reply:opacity-100 text-sv-text-subtle hover:text-red-500 transition-opacity p-0.5"
              title="Delete reply"
            >
              <Trash2 className="w-3 h-3" />
            </button>
          )}
        </div>

        {reply.isDeleted ? (
          <p className="text-xs text-sv-text-subtle italic py-0.5">[This comment has been deleted]</p>
        ) : (
          <FormattedCommentText content={reply.content} />
        )}

        {/* Translation Output for Reply */}
        {!reply.isDeleted && translationData && (
          <div className="mt-1 p-2 rounded-xl bg-sv-surface-secondary border border-sv-border flex flex-col gap-1 text-[11px] animate-fade-in">
            <div className="flex items-center justify-between text-sv-text-muted border-b border-sv-border/60 pb-0.5">
              <span className="flex items-center gap-1 text-sv-text-secondary">
                <Languages className="w-3 h-3 text-[#FF3038]" />
                <span>
                  Translated to {TRANSLATION_LANGUAGES[translationData.targetLanguage] || translationData.targetLanguage}
                </span>
              </span>
              <button
                type="button"
                onClick={toggleTranslationView}
                className="text-[#FF3038] hover:underline font-medium text-[10px]"
              >
                {showTranslation ? 'Show original' : 'See translation'}
              </button>
            </div>
            <div className="text-sv-text text-xs">
              {showTranslation ? (
                <FormattedCommentText content={translationData.translatedText} />
              ) : (
                <FormattedCommentText content={reply.content} />
              )}
            </div>
          </div>
        )}

        {/* Translation Error for Reply */}
        {!reply.isDeleted && translationError && (
          <div className="flex items-center justify-between gap-1 text-[10px] text-red-600 dark:text-red-400 bg-red-500/10 px-2 py-0.5 rounded mt-0.5">
            <span>{translationError}</span>
            <button
              type="button"
              onClick={() => handleTranslate()}
              className="text-[#FF3038] underline font-semibold"
            >
              Retry
            </button>
          </div>
        )}

        {/* Reaction and Reply Bar for Replies */}
        {!reply.isDeleted && (
          <div className="flex flex-wrap items-center gap-3 text-[11px] text-sv-text-muted pt-0.5">
            <button
              type="button"
              onClick={() => handleReaction('like')}
              className={`flex items-center gap-1 transition-colors p-0.5 hover:text-sv-text ${
                myReaction === 'like' ? 'text-[#FF3038] font-bold' : ''
              }`}
              title="Like reply"
            >
              <ThumbsUp className={`w-3 h-3 ${myReaction === 'like' ? 'fill-current' : ''}`} />
              {likes > 0 && <span>{likes}</span>}
            </button>

            <button
              type="button"
              onClick={() => handleReaction('dislike')}
              className={`flex items-center gap-1 transition-colors p-0.5 hover:text-sv-text ${
                myReaction === 'dislike' ? 'text-[#FF3038] font-bold' : ''
              }`}
              title="Dislike reply"
            >
              <ThumbsDown className={`w-3 h-3 ${myReaction === 'dislike' ? 'fill-current' : ''}`} />
            </button>

            {currentUserId && replyAuthor.username && (
              <button
                type="button"
                onClick={() => onReplyToUser(replyAuthor.username)}
                className="hover:text-sv-text transition-colors font-medium text-[10px] ml-1"
              >
                Reply
              </button>
            )}

            {/* Translate reply */}
            <div className="flex items-center gap-1 ml-auto sm:ml-0 bg-sv-surface-secondary border border-sv-border rounded px-1 py-0.2">
              <button
                type="button"
                onClick={() => {
                  if (translationData) {
                    toggleTranslationView();
                  } else {
                    handleTranslate();
                  }
                }}
                disabled={isTranslating}
                className="flex items-center gap-1 text-[10px] text-sv-text-muted hover:text-sv-text transition-colors"
                title="Translate reply"
              >
                {isTranslating ? (
                  <Loader2 className="w-2.5 h-2.5 animate-spin text-[#FF3038]" />
                ) : (
                  <Languages className="w-2.5 h-2.5 text-[#FF3038]" />
                )}
                <span>
                  {isTranslating
                    ? 'Translating...'
                    : translationData
                    ? showTranslation
                      ? 'Original'
                      : 'Translate'
                    : 'Translate'}
                </span>
              </button>

              <select
                value={targetLang}
                onChange={(e) => {
                  const newLang = e.target.value;
                  setTargetLang(newLang);
                  handleTranslate(newLang);
                }}
                disabled={isTranslating}
                className="bg-transparent text-[9px] text-sv-text-muted hover:text-sv-text outline-none cursor-pointer py-0.2 px-0.5 rounded border-none font-medium"
              >
                {Object.entries(TRANSLATION_LANGUAGES).map(([code, name]) => (
                  <option key={code} value={code} className="bg-sv-card text-sv-text">
                    {name}
                  </option>
                ))}
              </select>
            </div>

            {/* Report reply button */}
            {currentUserId && !isReplyAuthor && (
              <button
                type="button"
                onClick={() => setIsReportModalOpen(true)}
                className="flex items-center gap-1 text-[10px] text-sv-text-subtle hover:text-red-500 transition-colors p-0.5 ml-1"
                title="Report reply"
              >
                <Flag className="w-2.5 h-2.5" />
                <span>Report</span>
              </button>
            )}
          </div>
        )}
      </div>

      {/* Reply Report Modal */}
      <ReportModal
        isOpen={isReportModalOpen}
        onClose={() => setIsReportModalOpen(false)}
        entityType="Comment"
        entityId={reply._id}
        entityTitle={reply.content?.slice(0, 50)}
      />
    </div>
  );
}

// ─── Delete Confirmation Modal ────────────────────────────────
function DeleteConfirmModal({ isOpen, onClose, onConfirm, hasReplies }) {
  const [isDeleting, setIsDeleting] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e) => {
      if (e.key === 'Escape' && !isDeleting) onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, isDeleting, onClose]);

  if (!isOpen) return null;

  const handleConfirm = async () => {
    setIsDeleting(true);
    try {
      await onConfirm();
    } finally {
      setIsDeleting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 dark:bg-black/80 backdrop-blur-sm animate-fade-in"
      onClick={(e) => {
        if (e.target === e.currentTarget && !isDeleting) onClose();
      }}
      role="dialog"
      aria-modal="true"
      aria-labelledby="delete-dialog-title"
    >
      <div className="w-full max-w-sm bg-sv-elevated border border-sv-border rounded-2xl p-5 shadow-2xl flex flex-col gap-4">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-full bg-red-500/10 flex items-center justify-center shrink-0">
            <Trash2 className="w-5 h-5 text-red-500 dark:text-red-400" />
          </div>
          <div>
            <h4 id="delete-dialog-title" className="text-sm font-bold text-sv-text">Delete Comment?</h4>
            <p className="text-xs text-sv-text-muted mt-0.5">
              {hasReplies
                ? 'This comment has replies. The text will be replaced with a deleted placeholder to preserve the reply thread.'
                : 'Are you sure you want to delete this comment? This action cannot be undone.'}
            </p>
          </div>
        </div>

        <div className="flex items-center justify-end gap-2.5 pt-2 border-t border-sv-border/60">
          <Button variant="ghost" size="xs" onClick={onClose} disabled={isDeleting}>
            Cancel
          </Button>
          <Button
            variant="danger"
            size="xs"
            onClick={handleConfirm}
            isLoading={isDeleting}
            className="bg-[#FF3038] hover:bg-[#E0222A] text-white"
          >
            Delete
          </Button>
        </div>
      </div>
    </div>
  );
}

// ─── Comment History Modal ────────────────────────────────────
function CommentHistoryModal({ isOpen, onClose, commentId }) {
  const [history, setHistory] = useState([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState(null);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  useEffect(() => {
    if (!isOpen || !commentId) return;
    setIsLoading(true);
    setError(null);
    commentService
      .getHistory(commentId)
      .then((res) => {
        if (res.data?.success) {
          setHistory(res.data.data?.history || []);
        }
      })
      .catch((err) => {
        setError(err.response?.data?.message || 'Failed to load comment history.');
      })
      .finally(() => {
        setIsLoading(false);
      });
  }, [isOpen, commentId]);

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 dark:bg-black/80 backdrop-blur-sm animate-fade-in"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      role="dialog"
      aria-modal="true"
      aria-labelledby="history-dialog-title"
    >
      <div className="w-full max-w-md bg-sv-elevated border border-sv-border rounded-2xl p-5 shadow-2xl flex flex-col gap-4 max-h-[80vh]">
        {/* Header */}
        <div className="flex items-center justify-between pb-3 border-b border-sv-border/60">
          <div className="flex items-center gap-2 text-sv-text font-bold text-sm">
            <History className="w-4 h-4 text-[#FF3038]" />
            <span id="history-dialog-title">Comment Version History</span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-sv-text-muted hover:text-sv-text p-1 rounded-lg"
            aria-label="Close dialog"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Content */}
        <div className="overflow-y-auto flex flex-col gap-3 pr-1">
          {isLoading ? (
            <div className="flex justify-center py-8">
              <Loader2 className="w-6 h-6 text-[#FF3038] animate-spin" />
            </div>
          ) : error ? (
            <div className="text-xs text-red-600 dark:text-red-400 py-4 text-center">{error}</div>
          ) : history.length === 0 ? (
            <div className="text-xs text-sv-text-subtle py-4 text-center">No history records found.</div>
          ) : (
            history.map((item, idx) => (
              <div
                key={item._id || idx}
                className="p-3 bg-sv-surface-secondary border border-sv-border rounded-xl flex flex-col gap-1.5 text-xs"
              >
                <div className="flex items-center justify-between text-[11px] text-sv-text-muted">
                  <div className="flex items-center gap-1.5">
                    <span className="capitalize font-semibold text-sv-text px-1.5 py-0.2 rounded bg-sv-subtle">
                      {item.action}
                    </span>
                    {item.location && (
                      <span className="flex items-center gap-0.5 text-sv-text-muted">
                        <MapPin className="w-2.5 h-2.5 text-[#FF3038]" />
                        {item.location}
                      </span>
                    )}
                  </div>
                  <span className="text-[10px] text-sv-text-subtle">
                    {formatTimeAgo(item.createdAt)}
                  </span>
                </div>

                {item.previousContent && (
                  <div className="mt-1">
                    <span className="text-[10px] text-sv-text-subtle font-semibold block">Previous:</span>
                    <p className="text-sv-text-muted text-[11px] line-through bg-sv-input p-1.5 rounded border border-sv-border/60">
                      {item.previousContent}
                    </p>
                  </div>
                )}

                <div>
                  <span className="text-[10px] text-sv-text-subtle font-semibold block">Content:</span>
                  <p className="text-sv-text text-xs bg-sv-input p-1.5 rounded border border-sv-border/60 font-medium">
                    {item.updatedContent}
                  </p>
                </div>
              </div>
            ))
          )}
        </div>

        {/* Footer */}
        <div className="flex justify-end pt-2 border-t border-sv-border/60">
          <Button variant="ghost" size="xs" onClick={onClose}>
            Close
          </Button>
        </div>
      </div>
    </div>
  );
}
