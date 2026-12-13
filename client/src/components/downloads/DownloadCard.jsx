import React from 'react';
import { Link } from 'react-router-dom';
import {
  Download,
  CheckCircle2,
  Clock,
  AlertCircle,
  XCircle,
  RotateCcw,
  Loader2,
  FileVideo,
} from 'lucide-react';
import Avatar from '../ui/Avatar.jsx';
import Button from '../ui/Button.jsx';
import {
  formatDuration,
  formatTimeAgo,
  formatFileSize,
  optimizeCloudinaryUrl,
  resolveMediaUrl,
} from '../../utils/formatters.js';

export default function DownloadCard({
  download,
  onDownloadFile,
  onCancelDownload,
  onRetryDownload,
  actionLoadingId,
}) {
  const isActionLoading = actionLoadingId === download._id;
  const video = download.video;

  // Status configuration
  const statusConfig = {
    pending: {
      label: 'Pending',
      color: 'bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-500/25',
      icon: Clock,
      description: 'Reserved in queue',
    },
    processing: {
      label: 'Processing',
      color: 'bg-blue-500/10 text-blue-700 dark:text-blue-300 border-blue-500/25',
      icon: Loader2,
      animateIcon: true,
      description: 'Preparing secure stream',
    },
    completed: {
      label: 'Completed',
      color: 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/25',
      icon: CheckCircle2,
      description: 'Ready to save',
    },
    failed: {
      label: 'Failed',
      color: 'bg-rose-500/10 text-rose-700 dark:text-rose-300 border-rose-500/25',
      icon: AlertCircle,
      description: download.failureReason || 'Download failed',
    },
    interrupted: {
      label: 'Interrupted',
      color: 'bg-orange-500/10 text-orange-700 dark:text-orange-300 border-orange-500/25',
      icon: RotateCcw,
      description: 'Network interrupted',
    },
    cancelled: {
      label: 'Cancelled',
      color: 'bg-sv-subtle text-sv-text-muted border-sv-border',
      icon: XCircle,
      description: 'Cancelled by user',
    },
  };

  const statusInfo = statusConfig[download.status] || statusConfig.pending;
  const StatusIcon = statusInfo.icon;

  // Plan badge styling
  const planBadges = {
    free: 'bg-sv-subtle text-sv-text-secondary border-sv-border',
    bronze: 'bg-amber-500/15 text-amber-800 dark:text-amber-300 border-amber-500/30',
    silver: 'bg-slate-500/15 text-slate-700 dark:text-slate-200 border-slate-500/30',
    gold: 'bg-yellow-500/15 text-yellow-700 dark:text-yellow-300 border-yellow-500/30',
  };
  const planClass = planBadges[download.subscriptionPlan] || planBadges.free;

  // Format creation time
  let formattedDateTime = 'Recently';
  if (download.createdAt) {
    try {
      const date = new Date(download.createdAt);
      formattedDateTime = new Intl.DateTimeFormat('en-IN', {
        dateStyle: 'medium',
        timeStyle: 'short',
      }).format(date);
    } catch {
      formattedDateTime = formatTimeAgo(download.createdAt);
    }
  }

  return (
    <div className="bg-sv-card border border-sv-border hover:border-sv-border-hover rounded-2xl p-4 transition-all duration-200 flex flex-col sm:flex-row gap-4 items-start sm:items-center justify-between group">
      {/* Left side: Thumbnail + Video metadata */}
      <div className="flex items-start sm:items-center gap-3.5 flex-1 min-w-0 w-full sm:w-auto">
        {/* Thumbnail container */}
        <Link
          to={video ? `/watch/${video._id}` : '#'}
          className="relative w-28 sm:w-36 aspect-video rounded-xl overflow-hidden bg-sv-surface-secondary border border-sv-border shrink-0 block group-hover:ring-2 group-hover:ring-[#FF3038]/30 transition-all select-none"
        >
          {resolveMediaUrl(video?.thumbnail) ? (
            <img
              src={optimizeCloudinaryUrl(video.thumbnail, { width: 320 })}
              alt={video.title || 'Video thumbnail'}
              className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-105"
              loading="lazy"
            />
          ) : (
            <div className="w-full h-full flex items-center justify-center bg-sv-surface-secondary text-sv-text-subtle">
              <FileVideo className="w-8 h-8" />
            </div>
          )}

          {/* Duration overlay */}
          {Boolean(video?.duration) && (
            <div className="absolute bottom-1 right-1 bg-black/80 px-1.5 py-0.5 rounded text-[10px] font-semibold text-white tracking-wider">
              {formatDuration(video.duration)}
            </div>
          )}
        </Link>

        {/* Video details */}
        <div className="flex-1 min-w-0 pr-2">
          {/* Title */}
          <Link
            to={video ? `/watch/${video._id}` : '#'}
            className="text-sm font-semibold text-sv-text hover:text-[#FF3038] line-clamp-1 transition-colors tracking-tight block"
            title={video?.title || 'Untitled Video'}
          >
            {video?.title || (
              <span className="italic text-sv-text-subtle">Video no longer available</span>
            )}
          </Link>

          {/* Creator channel */}
          <div className="flex items-center gap-2 mt-1">
            {video?.creatorAvatar && (
              <Avatar
                src={video.creatorAvatar}
                name={video.creator}
                size="xs"
              />
            )}
            <span className="text-xs text-sv-text-muted truncate font-medium">
              {video?.creator || 'StreamVibe Creator'}
            </span>
          </div>

          {/* Badges row: Status, Plan, Size, Date */}
          <div className="flex items-center gap-2 flex-wrap mt-2">
            {/* Status Badge */}
            <span
              className={`inline-flex items-center gap-1 text-[11px] font-semibold px-2.5 py-0.5 rounded-full border ${statusInfo.color}`}
            >
              <StatusIcon
                className={`w-3 h-3 ${statusInfo.animateIcon ? 'animate-spin' : ''}`}
              />
              <span>{statusInfo.label}</span>
            </span>

            {/* Plan Badge */}
            <span
              className={`text-[10px] font-bold px-2 py-0.5 rounded-full uppercase tracking-wider border ${planClass}`}
            >
              {download.subscriptionPlan}
            </span>

            {/* File size */}
            <span className="text-xs text-sv-text-muted font-mono">
              {formatFileSize(download.fileSize)}
            </span>

            {/* Date time */}
            <span className="text-xs text-sv-text-subtle hidden md:inline">
              • {formattedDateTime}
            </span>
          </div>
        </div>
      </div>

      {/* Right side: Action Buttons */}
      <div className="flex items-center gap-2 w-full sm:w-auto justify-end border-t border-sv-border/60 sm:border-t-0 pt-3 sm:pt-0 shrink-0">
        {/* Completed status: Download / Save file */}
        {download.status === 'completed' && (
          <Button
            variant="primary"
            size="sm"
            leftIcon={isActionLoading ? Loader2 : Download}
            disabled={isActionLoading || !video}
            onClick={() => onDownloadFile(download)}
            className="rounded-xl w-full sm:w-auto"
            title="Download video file to device"
          >
            {isActionLoading ? 'Downloading...' : 'Save File'}
          </Button>
        )}

        {/* Pending or Processing status: Stream file or Cancel */}
        {(download.status === 'pending' || download.status === 'processing') && (
          <>
            <Button
              variant="secondary"
              size="sm"
              leftIcon={isActionLoading ? Loader2 : Download}
              disabled={isActionLoading || !video}
              onClick={() => onDownloadFile(download)}
              className="rounded-xl text-xs"
            >
              {download.status === 'processing' ? 'Save Stream' : 'Start Download'}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              leftIcon={XCircle}
              disabled={isActionLoading}
              onClick={() => onCancelDownload(download)}
              className="text-sv-text-muted hover:text-red-500 text-xs rounded-xl"
              title="Cancel download request and release reserved quota"
            >
              Cancel
            </Button>
          </>
        )}

        {/* Failed or Interrupted status: Retry */}
        {(download.status === 'failed' || download.status === 'interrupted' || download.status === 'cancelled') && (
          <Button
            variant="secondary"
            size="sm"
            leftIcon={isActionLoading ? Loader2 : RotateCcw}
            disabled={isActionLoading || !video}
            onClick={() => onRetryDownload(download)}
            className="rounded-xl w-full sm:w-auto text-xs"
            title="Retry download request"
          >
            {isActionLoading ? 'Retrying...' : 'Retry'}
          </Button>
        )}
      </div>
    </div>
  );
}
