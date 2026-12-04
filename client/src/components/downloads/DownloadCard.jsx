import React, { useState } from 'react';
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
  ExternalLink,
  ShieldAlert,
} from 'lucide-react';
import Avatar from '../ui/Avatar.jsx';
import Button from '../ui/Button.jsx';
import {
  formatDuration,
  formatTimeAgo,
  formatFileSize,
  optimizeCloudinaryUrl,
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
      color: 'bg-amber-500/10 text-amber-300 border-amber-500/20',
      icon: Clock,
      description: 'Reserved in queue',
    },
    processing: {
      label: 'Processing',
      color: 'bg-blue-500/10 text-blue-300 border-blue-500/20',
      icon: Loader2,
      animateIcon: true,
      description: 'Preparing secure stream',
    },
    completed: {
      label: 'Completed',
      color: 'bg-emerald-500/10 text-emerald-300 border-emerald-500/20',
      icon: CheckCircle2,
      description: 'Ready to save',
    },
    failed: {
      label: 'Failed',
      color: 'bg-rose-500/10 text-rose-300 border-rose-500/20',
      icon: AlertCircle,
      description: download.failureReason || 'Download failed',
    },
    interrupted: {
      label: 'Interrupted',
      color: 'bg-orange-500/10 text-orange-300 border-orange-500/20',
      icon: RotateCcw,
      description: 'Network interrupted',
    },
    cancelled: {
      label: 'Cancelled',
      color: 'bg-zinc-800 text-zinc-400 border-zinc-700',
      icon: XCircle,
      description: 'Cancelled by user',
    },
  };

  const statusInfo = statusConfig[download.status] || statusConfig.pending;
  const StatusIcon = statusInfo.icon;

  // Plan badge styling
  const planBadges = {
    free: 'bg-zinc-800 text-zinc-300 border-zinc-700',
    bronze: 'bg-amber-950/70 text-amber-300 border-amber-800/80',
    silver: 'bg-slate-800 text-slate-200 border-slate-600',
    gold: 'bg-yellow-500/10 text-yellow-300 border-yellow-500/30',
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
    <div className="bg-[#17171D] border border-[#23232C] hover:border-[#2D2D38] rounded-2xl p-4 transition-all duration-200 flex flex-col sm:flex-row gap-4 items-start sm:items-center justify-between group">
      {/* Left side: Thumbnail + Video metadata */}
      <div className="flex items-start sm:items-center gap-3.5 flex-1 min-w-0 w-full sm:w-auto">
        {/* Thumbnail container */}
        <Link
          to={video ? `/watch/${video._id}` : '#'}
          className="relative w-28 sm:w-36 aspect-video rounded-xl overflow-hidden bg-zinc-900 border border-white/5 shrink-0 block group-hover:ring-2 group-hover:ring-[#FF3038]/30 transition-all select-none"
        >
          {video?.thumbnail ? (
            <img
              src={optimizeCloudinaryUrl(video.thumbnail, { width: 320 })}
              alt={video.title || 'Video thumbnail'}
              className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-105"
              loading="lazy"
            />
          ) : (
            <div className="w-full h-full flex items-center justify-center bg-zinc-900 text-zinc-600">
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
            className="text-sm font-semibold text-white hover:text-[#FF3038] line-clamp-1 transition-colors tracking-tight block"
            title={video?.title || 'Untitled Video'}
          >
            {video?.title || (
              <span className="italic text-zinc-500">Video no longer available</span>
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
            <span className="text-xs text-[#A1A1AA] truncate font-medium">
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
            <span className="text-xs text-zinc-400 font-mono">
              {formatFileSize(download.fileSize)}
            </span>

            {/* Date time */}
            <span className="text-xs text-zinc-500 hidden md:inline">
              • {formattedDateTime}
            </span>
          </div>
        </div>
      </div>

      {/* Right side: Action Buttons */}
      <div className="flex items-center gap-2 w-full sm:w-auto justify-end border-t border-white/5 sm:border-t-0 pt-3 sm:pt-0 shrink-0">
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
              className="text-zinc-400 hover:text-red-400 text-xs rounded-xl"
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
