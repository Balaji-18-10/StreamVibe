/**
 * StreamVibe Reusable Comment Moderation & Abuse Detection Service
 *
 * Provides multilingual, Unicode-safe abuse and spam detection:
 * - Duplicate comment detection
 * - Repeated character spam (e.g. "sooooooo", "aaaaaa")
 * - Excessive emoji repetition
 * - Excessive non-alphanumeric / special character ratio (Unicode-safe for Tamil, Hindi, etc.)
 * - Spam keywords & promotional patterns
 * - Malicious URLs, shorteners, raw IPs
 * - Excessive URLs (> 1)
 * - Excessive user mentions (> 5)
 * - Profanity and hate speech
 * - Harassment and threatening language
 */

// Common URL shorteners frequently leveraged in comment spam
const URL_SHORTENERS = [
  'bit.ly',
  'tinyurl.com',
  't.co',
  'goo.gl',
  'ow.ly',
  'is.gd',
  'buff.ly',
  'cutt.ly',
  'rb.gy',
  'shorturl.at',
  'tiny.cc',
  'adf.ly',
  'bc.vc',
];

// High-risk TLDs commonly abused for phishing/spam campaigns
const SUSPICIOUS_TLDS = [
  /\.xyz\b/i,
  /\.top\b/i,
  /\.click\b/i,
  /\.buzz\b/i,
  /\.loan\b/i,
  /\.fit\b/i,
  /\.work\b/i,
  /\.gq\b/i,
  /\.ml\b/i,
  /\.cf\b/i,
  /\.tk\b/i,
  /\.ga\b/i,
];

// Commercial spam, sub4sub, crypto scam & promotional patterns
const SPAM_PATTERNS = [
  /\b(sub\s*4\s*sub|sub\s*for\s*sub|subscribe\s*to\s*my\s*channel)\b/i,
  /\b(check\s*out\s*my\s*channel|visit\s*my\s*channel|watch\s*my\s*latest)\b/i,
  /\b(free\s*(crypto|bitcoin|btc|eth|ethereum|usdt|robux|vbucks|followers))\b/i,
  /\b(whatsapp\s*(me\s*at|number|group)?\s*[\d+\s-]{8,})/i,
  /\b(telegram\s*(@|channel|group|contact)?\s*[\w\d_]{3,})/i,
  /\b(earn\s*\$?\d{2,}\s*(daily|weekly|hourly|per\s*day|without\s*investment))\b/i,
  /\b(investment\s*guaranteed|profit\s*guaranteed|passive\s*income\s*scheme)\b/i,
  /\b(click\s*here\s*to\s*win|congratulations\s*you\s*won|claim\s*your\s*prize)\b/i,
  /\b(dm\s*me\s*on\s*insta(gram)?\s*for)\b/i,
  /\b(make\s*money\s*from\s*home\s*easily)\b/i,
  /\b(free\s*gift\s*card|free\s*giveaway\s*link)\b/i,
];

// Profanity, slurs and abusive language patterns (multilingual / standard)
const PROFANITY_PATTERNS = [
  /\b(fuck|shit|bitch|asshole|bastard|cunt|dickhead|motherfucker|whore|slut)\b/i,
  /\b(nigger|nigga|faggot|retard|chink|kike|spic)\b/i, // hate speech / slurs
  /\b(தேவிடியா|புண்டை|ஓத்தா|மயிரு|கூதி)\b/u, // Tamil abusive terms
  /\b(मादरचोद|बहनचोद|चूतिया|गांडू|भोसड़ीके)\b/u, // Hindi abusive terms
];

// Direct threat, violent incitement and extreme harassment patterns
const THREAT_PATTERNS = [
  /\b(i('ll|ll|\s*will)\s+[\w\s]{0,30}\b(kill|murder|hunt|shoot|stab|choke|destroy)\s+(you|u))\b/i,
  /\b((will|gonna)\s+[\w\s]{0,20}\b(kill|murder|hunt|shoot|stab|choke|destroy)\s+(you|u))\b/i,
  /\b(go\s*(kill|hang)\s*yourself|kys|die\s*in\s*a\s*fire)\b/i,
  /\b(you\s*deserve\s*to\s*(die|be\s*killed))\b/i,
  /\b(bomb\s*threat|will\s*find\s*(where\s*)?you\s*(live)?)\b/i,
];

// Unicode emoji matching regex
const EMOJI_REGEX = /\p{Extended_Pictographic}/gu;

// Standard URL matching regex
const URL_REGEX = /(?:https?:\/\/|www\.)[^\s<>"'{}|\\^`[\]]+/gi;

// Raw IPv4 address in URL pattern
const IP_URL_REGEX = /(?:https?:\/\/)?(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?(?:\/[^\s]*)?/i;

export class CommentModerationService {
  constructor(config = {}) {
    this.config = {
      maxRepeatedChars: config.maxRepeatedChars || 5, // e.g. "aaaaaa" -> 6 chars flagged
      maxEmojis: config.maxEmojis || 10,
      maxConsecutiveEmojis: config.maxConsecutiveEmojis || 5,
      maxSpecialCharRatio: config.maxSpecialCharRatio || 0.6, // Ratio of symbols to total chars
      minTextLengthForSpecialRatio: config.minTextLengthForSpecialRatio || 20,
      maxLinks: config.maxLinks || 1,
      maxMentions: config.maxMentions || 5,
      riskThresholds: {
        warning: 30,
        highRisk: 70,
      },
      ...config,
    };
  }

  /**
   * Safely normalize text for moderation inspection without destroying non-Latin Unicode scripts
   */
  normalizeText(text = '') {
    if (typeof text !== 'string') return '';
    return text
      .normalize('NFKC') // Normalize Unicode canonical & compatibility decompositions
      .replace(/[\u200B-\u200D\uFEFF\u00A0]/g, ' ') // Replace zero-width and non-breaking spaces with standard space
      .trim();
  }

  /**
   * Evaluates a comment for spam, abuse, threats, profanity, and suspicious links.
   *
   * @param {Object} params
   * @param {string} params.content - Comment text
   * @param {string} [params.authorId] - Author ObjectId
   * @param {string} [params.videoId] - Video ObjectId
   * @param {Array<string>} [params.recentAuthorComments] - Content of user's recent comments (for duplicate detection)
   * @returns {Object} { isClean, isWarning, isHighRisk, riskScore, action, flags, reasons }
   */
  evaluate({ content = '', authorId = null, videoId = null, recentAuthorComments = [] }) {
    const normalized = this.normalizeText(content);
    const flags = [];
    const reasons = [];
    let riskScore = 0;

    if (!normalized) {
      return {
        isClean: true,
        isWarning: false,
        isHighRisk: false,
        riskScore: 0,
        action: 'allow',
        flags: [],
        reasons: [],
      };
    }

    // 1. Check for Duplicate Comments
    if (Array.isArray(recentAuthorComments) && recentAuthorComments.length > 0) {
      const lowerNorm = normalized.toLowerCase();
      const duplicateCount = recentAuthorComments.filter(
        (prev) => this.normalizeText(prev).toLowerCase() === lowerNorm
      ).length;

      if (duplicateCount >= 2) {
        flags.push('duplicate_comment_burst');
        reasons.push('Repeated identical comment submitted multiple times');
        riskScore += 45;
      } else if (duplicateCount >= 1) {
        flags.push('duplicate_comment');
        reasons.push('Identical comment previously submitted');
        riskScore += 25;
      }
    }

    // 2. Check for Excessive Repeated Characters (e.g. "sooooooo goooood" or "aaaaaaa")
    // Captures any character repeated more than maxRepeatedChars times
    const repeatedCharRegex = new RegExp(`(.)\\1{${this.config.maxRepeatedChars},}`, 'gu');
    const repeatedMatches = normalized.match(repeatedCharRegex);
    if (repeatedMatches && repeatedMatches.length > 0) {
      flags.push('excessive_repeated_chars');
      reasons.push(`Contains excessively repeated characters (${repeatedMatches.length} occurrences)`);
      riskScore += Math.min(30, repeatedMatches.length * 15);
    }

    // 3. Check for Excessive Emoji Usage & Emoji Bombing
    const emojis = normalized.match(EMOJI_REGEX) || [];
    if (emojis.length > this.config.maxEmojis) {
      flags.push('excessive_emojis');
      reasons.push(`Excessive emoji usage (${emojis.length} emojis, limit is ${this.config.maxEmojis})`);
      riskScore += Math.min(35, 15 + (emojis.length - this.config.maxEmojis) * 2);
    }

    // Consecutive emoji repetition
    const consecutiveEmojiRegex = new RegExp(`(\\p{Extended_Pictographic}){${this.config.maxConsecutiveEmojis},}`, 'gu');
    if (consecutiveEmojiRegex.test(normalized)) {
      flags.push('consecutive_emoji_bombing');
      reasons.push(`Contains a continuous block of ${this.config.maxConsecutiveEmojis}+ emojis`);
      riskScore += 20;
    }

    // 4. Check for Suspicious Special-Character Ratio (Unicode-Safe)
    // Note: \p{L} matches all Unicode letters (Latin, Tamil, Devanagari, etc.), \p{N} matches numbers.
    // Whitespace and common sentence punctuation are permitted.
    if (normalized.length >= this.config.minTextLengthForSpecialRatio) {
      const validLetterOrNumber = normalized.match(/[\p{L}\p{N}]/gu) || [];
      const letterCount = validLetterOrNumber.length;
      const nonLetterRatio = (normalized.length - letterCount) / normalized.length;

      if (nonLetterRatio > this.config.maxSpecialCharRatio && emojis.length < 5) {
        flags.push('high_special_char_ratio');
        reasons.push(`Unusually high special character ratio (${Math.round(nonLetterRatio * 100)}%)`);
        riskScore += 25;
      }
    }

    // 5. Check for Spam Keywords & Promotional Patterns
    let spamMatches = 0;
    for (const pattern of SPAM_PATTERNS) {
      if (pattern.test(normalized)) {
        spamMatches++;
      }
    }
    if (spamMatches > 0) {
      flags.push('spam_promotional_content');
      reasons.push(`Detected promotional / scam keywords (${spamMatches} pattern matches)`);
      riskScore += Math.min(60, spamMatches * 35);
    }

    // 6. Check for URLs, Shorteners, Raw IPs & Link Limits
    const urls = normalized.match(URL_REGEX) || [];
    if (urls.length > 0) {
      // Excessive links
      if (urls.length > this.config.maxLinks) {
        flags.push('excessive_links');
        reasons.push(`Comment contains ${urls.length} links (maximum allowed is ${this.config.maxLinks})`);
        riskScore += 35;
      }

      // Check URL shorteners
      const usesShortener = urls.some((url) =>
        URL_SHORTENERS.some((shortener) => url.toLowerCase().includes(shortener))
      );
      if (usesShortener) {
        flags.push('suspicious_url_shortener');
        reasons.push('Contains URL shortener commonly associated with spam redirects');
        riskScore += 45;
      }

      // Check raw IP addresses
      if (IP_URL_REGEX.test(normalized)) {
        flags.push('raw_ip_url');
        reasons.push('Contains suspicious raw IP address URL');
        riskScore += 50;
      }

      // Check suspicious TLDs
      const hasSuspiciousTld = urls.some((url) =>
        SUSPICIOUS_TLDS.some((tldPattern) => tldPattern.test(url))
      );
      if (hasSuspiciousTld) {
        flags.push('suspicious_tld');
        reasons.push('Contains link to high-risk domain');
        riskScore += 30;
      }
    }

    // 7. Check for Excessive Mentions
    const mentions = normalized.match(/@([a-z0-9_.-]+)/gi) || [];
    if (mentions.length > this.config.maxMentions) {
      flags.push('excessive_mentions');
      reasons.push(`Contains ${mentions.length} user mentions (limit is ${this.config.maxMentions})`);
      riskScore += 30;
    }

    // 8. Check for Profanity and Abusive Language
    let profanityMatches = 0;
    for (const pattern of PROFANITY_PATTERNS) {
      if (pattern.test(normalized)) {
        profanityMatches++;
      }
    }
    if (profanityMatches > 0) {
      flags.push('profanity_or_slur');
      reasons.push(`Contains profanity, abusive language, or slur (${profanityMatches} pattern matches)`);
      riskScore += Math.min(70, profanityMatches * 40);
    }

    // 9. Check for Harassment and Violent Threats
    let threatMatches = 0;
    for (const pattern of THREAT_PATTERNS) {
      if (pattern.test(normalized)) {
        threatMatches++;
      }
    }
    if (threatMatches > 0) {
      flags.push('threat_or_violence');
      reasons.push('Contains violent threat or extreme harassment');
      riskScore += 90; // Immediate critical risk
    }

    // Normalize risk score between 0 and 100
    const finalScore = Math.min(100, Math.max(0, riskScore));

    const isHighRisk = finalScore >= this.config.riskThresholds.highRisk;
    const isWarning = !isHighRisk && finalScore >= this.config.riskThresholds.warning;
    const isClean = !isHighRisk && !isWarning;

    // Recommended system action
    let action = 'allow';
    if (isHighRisk) {
      action = 'block'; // Severe abuse or threats
    } else if (isWarning) {
      action = 'hold_for_review'; // Flagged for moderation queue
    }

    return {
      isClean,
      isWarning,
      isHighRisk,
      riskScore: finalScore,
      action,
      flags,
      reasons,
    };
  }
}

// Export singleton instance with default configuration
const defaultModerationService = new CommentModerationService();
export default defaultModerationService;
