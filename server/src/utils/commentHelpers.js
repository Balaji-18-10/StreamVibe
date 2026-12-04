/**
 * Configurable time windows (in minutes)
 * Default is 15 minutes as per specification.
 */
export const COMMENT_EDIT_WINDOW_MINUTES = parseInt(process.env.COMMENT_EDIT_WINDOW_MINUTES, 10) || 15;
export const COMMENT_DELETE_WINDOW_MINUTES = parseInt(process.env.COMMENT_DELETE_WINDOW_MINUTES, 10) || 15;

/**
 * Sanitize comment text to prevent XSS.
 * Removes HTML tags, scripts, and javascript: protocols.
 */
export const sanitizeCommentText = (input) => {
  if (typeof input !== 'string') return '';
  return input
    .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, '')
    .replace(/<style\b[^<]*(?:(?!<\/style>)<[^<]*)*<\/style>/gi, '')
    .replace(/<[^>]+>/g, '')
    .replace(/javascript:/gi, '')
    .replace(/on\w+\s*=/gi, '')
    .trim();
};

/**
 * Sanitize optional user-provided location.
 */
export const sanitizeLocation = (input) => {
  if (typeof input !== 'string') return '';
  return input
    .replace(/<[^>]+>/g, '')
    .trim()
    .slice(0, 100);
};

/**
 * Detect language based on content script patterns or user input.
 */
export const detectLanguage = (text, userLanguage) => {
  if (userLanguage && typeof userLanguage === 'string') {
    const cleaned = userLanguage.trim().toLowerCase();
    if (/^[a-z]{2,5}(-[a-z0-9]+)?$/.test(cleaned)) {
      return cleaned;
    }
  }

  if (!text || typeof text !== 'string') return 'en';

  if (/[\u0B80-\u0BFF]/.test(text)) return 'ta'; // Tamil
  if (/[\u0900-\u097F]/.test(text)) return 'hi'; // Hindi / Devanagari
  if (/[\u0C00-\u0C7F]/.test(text)) return 'te'; // Telugu
  if (/[\u0980-\u09FF]/.test(text)) return 'bn'; // Bengali
  if (/[\u0600-\u06FF]/.test(text)) return 'ar'; // Arabic
  if (/[\u0400-\u04FF]/.test(text)) return 'ru'; // Cyrillic
  if (/[\u3040-\u309F\u30A0-\u30FF]/.test(text)) return 'ja'; // Japanese
  if (/[\uAC00-\uD7AF]/.test(text)) return 'ko'; // Korean
  if (/[\u4E00-\u9FFF]/.test(text)) return 'zh'; // Chinese
  if (/[¿¡]/.test(text)) return 'es'; // Spanish markers

  return 'en';
};

/**
 * Supported translation and detection languages (ISO 639-1)
 */
export const SUPPORTED_LANGUAGES = {
  en: 'English',
  ta: 'Tamil',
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

export const isValidLanguageCode = (code) => {
  if (!code || typeof code !== 'string') return false;
  const clean = code.trim().toLowerCase();
  return Boolean(SUPPORTED_LANGUAGES[clean]);
};

/**
 * Extract unique @username mentions from text.
 * Usernames match [a-zA-Z0-9_.-]+ (3 to 30 chars).
 * Returns array of lowercase unique usernames.
 */
export const extractMentions = (input) => {
  if (typeof input !== 'string') return [];
  const regex = /@([a-zA-Z0-9_.-]{3,30})/g;
  const matches = new Set();
  let match;
  while ((match = regex.exec(input)) !== null) {
    if (match[1]) {
      matches.add(match[1].toLowerCase());
    }
  }
  return Array.from(matches);
};
