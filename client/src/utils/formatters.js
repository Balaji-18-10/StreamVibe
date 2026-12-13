import { formatDistanceToNowStrict } from 'date-fns';

/**
 * Format raw view count into clean human-readable text (e.g. 1.2K, 3.4M).
 * @param {number} count
 * @returns {string}
 */
export const formatViews = (count = 0) => {
  const num = Number(count) || 0;
  if (num >= 1_000_000_000) {
    return `${(num / 1_000_000_000).toFixed(1).replace(/\.0$/, '')}B views`;
  }
  if (num >= 1_000_000) {
    return `${(num / 1_000_000).toFixed(1).replace(/\.0$/, '')}M views`;
  }
  if (num >= 1_000) {
    return `${(num / 1_000).toFixed(1).replace(/\.0$/, '')}K views`;
  }
  return `${num} ${num === 1 ? 'view' : 'views'}`;
};

/**
 * Format duration in seconds to MM:SS or HH:MM:SS.
 * @param {number} totalSeconds
 * @returns {string}
 */
export const formatDuration = (totalSeconds = 0) => {
  const sec = Math.max(0, Math.floor(Number(totalSeconds) || 0));
  const hours = Math.floor(sec / 3600);
  const minutes = Math.floor((sec % 3600) / 60);
  const seconds = sec % 60;

  const paddedSec = String(seconds).padStart(2, '0');
  if (hours > 0) {
    const paddedMin = String(minutes).padStart(2, '0');
    return `${hours}:${paddedMin}:${paddedSec}`;
  }
  return `${minutes}:${paddedSec}`;
};

/**
 * Format relative time ago (e.g. 2 hours ago, 3 days ago).
 * @param {string|Date} date
 * @returns {string}
 */
export const formatTimeAgo = (date) => {
  if (!date) return 'Recently';
  try {
    const parsed = new Date(date);
    if (isNaN(parsed.getTime())) return 'Recently';
    return `${formatDistanceToNowStrict(parsed)} ago`;
  } catch {
    return 'Recently';
  }
};

/**
 * Format date for joined/created timestamp (e.g. Nov 3, 2026).
 * @param {string|Date} date
 * @returns {string}
 */
export const formatJoinedDate = (date) => {
  if (!date) return 'Recently';
  try {
    const parsed = new Date(date);
    if (isNaN(parsed.getTime())) return 'Recently';
    return parsed.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  } catch {
    return 'Recently';
  }
};

/**
 * Safely unwraps string URLs or media metadata objects ({ url, secure_url, src })
 * into a validated URL string, returning '' when missing or invalid (preventing
 * `<img src="[object Object]">` requests).
 *
 * @param {unknown} source
 * @returns {string}
 */
export const resolveMediaUrl = (source) => {
  if (!source) return '';

  let candidate = '';
  if (typeof source === 'string') {
    candidate = source.trim();
  } else if (typeof source === 'object') {
    const rawNested = source.url ?? source.secure_url ?? source.src ?? '';
    if (typeof rawNested === 'string') {
      candidate = rawNested.trim();
    }
  }

  if (!candidate) return '';
  const lower = candidate.toLowerCase();
  if (
    lower === '[object object]' ||
    lower === 'null' ||
    lower === 'undefined' ||
    lower.startsWith('javascript:') ||
    lower.startsWith('vbscript:')
  ) {
    return '';
  }

  if (
    lower.startsWith('http://') ||
    lower.startsWith('https://') ||
    lower.startsWith('/') ||
    lower.startsWith('blob:') ||
    lower.startsWith('data:image/')
  ) {
    return candidate;
  }

  return '';
};

/**
 * Automatically injects Cloudinary dynamic optimization transformations:
 * f_auto (format negotiation: AVIF/WebP) and q_auto (intelligent quality compression).
 * Supports optional width scaling.
 * @param {unknown} url
 * @param {object} options
 * @returns {string}
 */
export const optimizeCloudinaryUrl = (url, { width, quality = 'auto', format = 'auto' } = {}) => {
  const cleanUrl = resolveMediaUrl(url);
  if (!cleanUrl || !cleanUrl.includes('cloudinary.com')) return cleanUrl;
  if (cleanUrl.includes('/f_auto') || cleanUrl.includes('/q_auto')) return cleanUrl;

  // Protect video stream assets: Do not apply image format optimizations to video files
  if (cleanUrl.includes('/video/upload/') || cleanUrl.match(/\.(mp4|webm|mkv|mov|m4v)(\?.*)?$/i)) {
    return cleanUrl;
  }

  const transformations = [`f_${format}`, `q_${quality}`];
  if (width) transformations.push(`w_${width}`, 'c_limit');
  const transformStr = transformations.join(',');

  return cleanUrl.replace('/upload/', `/upload/${transformStr}/`);
};

export const USERNAME_REGEX = /^[a-z0-9_.-]+$/;

/**
 * Normalizes and validates usernames consistently with backend User.model & updateProfile rules:
 * lowercase, no whitespace, 3–30 chars matching /^[a-z0-9_.-]+$/.
 *
 * @param {string} rawUsername
 * @returns {{ valid: boolean, normalized: string, error: string }}
 */
export const validateUsernameInput = (rawUsername = '') => {
  const normalized = String(rawUsername || '').trim().toLowerCase().replace(/\s+/g, '');
  if (!normalized) {
    return { valid: false, normalized, error: 'Please enter a username.' };
  }
  if (normalized.length < 3 || normalized.length > 30) {
    return { valid: false, normalized, error: 'Username must be between 3 and 30 characters.' };
  }
  if (!USERNAME_REGEX.test(normalized)) {
    return {
      valid: false,
      normalized,
      error: 'Username can only contain lowercase letters, numbers, underscores (_), dots (.), and hyphens (-).',
    };
  }
  return { valid: true, normalized, error: '' };
};

/**
 * Format file size in bytes to human-readable string (e.g. 15.4 MB, 1.2 GB).
 * @param {number} bytes
 * @returns {string}
 */
export const formatFileSize = (bytes = 0) => {
  const num = Number(bytes) || 0;
  if (num <= 0) return 'Ready to stream';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.floor(Math.log(num) / Math.log(1024));
  return `${(num / Math.pow(1024, i)).toFixed(1)} ${units[i]}`;
};
