import crypto from 'crypto';
import nodemailer from 'nodemailer';
import logger from '../utils/logger.js';

let smtpTransporter = null;
let nonProdOtpSink = null;

const PLACEHOLDER_FRAGMENTS = [
  'placeholder',
  'your_resend_api_key',
  're_your_resend',
  'replace_with_high_entropy',
  'your_super_secret',
  'your_smtp_',
  'no-reply@example.com',
  'no-reply@streamvibe.local',
  'smtp.example.com',
];

function isPlaceholderValue(val) {
  if (!val || typeof val !== 'string') return true;
  const lower = val.trim().toLowerCase();
  if (!lower) return true;
  return PLACEHOLDER_FRAGMENTS.some((frag) => lower.includes(frag));
}

function extractEmailAddress(fromHeader = '') {
  const trimmed = String(fromHeader || '').trim();
  const angleMatch = trimmed.match(/<([^<>]+)>/);
  return (angleMatch ? angleMatch[1] : trimmed).trim();
}

function isValidSenderFromHeader(fromHeader = '') {
  if (isPlaceholderValue(fromHeader)) return false;
  const addr = extractEmailAddress(fromHeader);
  if (!addr || addr.endsWith('.local')) return false;
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(addr);
}

/**
 * Evaluates production OTP readiness across Email provider, EMAIL_FROM, and OTP_HMAC_SECRET.
 * Never returns secret values — only booleans and missing variable names.
 *
 * @param {NodeJS.ProcessEnv} [env=process.env]
 * @returns {{
 *   ready: boolean,
 *   isProduction: boolean,
 *   provider: string,
 *   hasHmacSecret: boolean,
 *   hasEmailFrom: boolean,
 *   hasLiveTransport: boolean,
 *   missingVars: string[],
 *   issues: string[]
 * }}
 */
export function validateEmailOtpConfig(env = process.env) {
  const isProduction = env.NODE_ENV === 'production';
  const preferredProvider = String(env.EMAIL_OTP_PROVIDER || '').trim().toLowerCase();
  const resendKey = String(env.RESEND_API_KEY || '').trim();
  const smtpHost = String(env.SMTP_HOST || '').trim();
  const smtpUser = String(env.SMTP_USER || '').trim();
  const smtpPass = String(env.SMTP_PASS || '').trim();
  const emailFrom = String(env.EMAIL_FROM || '').trim();
  const hmacSecret = String(env.OTP_HMAC_SECRET || env.OTP_SECRET || '').trim();

  const hasValidResend = Boolean(resendKey && !isPlaceholderValue(resendKey));
  const hasValidSmtp = Boolean(
    smtpHost && !isPlaceholderValue(smtpHost) && smtpUser && !isPlaceholderValue(smtpUser) && smtpPass && !isPlaceholderValue(smtpPass)
  );
  const hasHmacSecret = Boolean(hmacSecret && !isPlaceholderValue(hmacSecret));
  const hasEmailFrom = isValidSenderFromHeader(emailFrom);

  let activeProvider = preferredProvider || (hasValidResend ? 'resend' : hasValidSmtp ? 'smtp' : isProduction ? 'unconfigured' : 'mock');
  let hasLiveTransport = false;

  if (preferredProvider === 'resend') {
    hasLiveTransport = hasValidResend;
  } else if (preferredProvider === 'smtp') {
    hasLiveTransport = hasValidSmtp;
  } else if (preferredProvider === 'mock' || preferredProvider === 'disabled') {
    hasLiveTransport = false;
  } else {
    hasLiveTransport = hasValidResend || hasValidSmtp;
    if (!preferredProvider && isProduction) {
      activeProvider = hasValidResend ? 'resend' : hasValidSmtp ? 'smtp' : 'unconfigured';
    }
  }

  const missingVars = [];
  const issues = [];

  if (isProduction) {
    if (!hasHmacSecret) {
      missingVars.push('OTP_HMAC_SECRET');
      issues.push('OTP_HMAC_SECRET is missing or uses a template placeholder.');
    }
    if (!hasEmailFrom) {
      missingVars.push('EMAIL_FROM');
      issues.push('EMAIL_FROM must be configured with a verified production sender address.');
    }
    if (preferredProvider === 'mock' || preferredProvider === 'disabled') {
      issues.push(`EMAIL_OTP_PROVIDER=${preferredProvider} cannot be used for OTP delivery in production.`);
    }
    if (!hasLiveTransport) {
      if (preferredProvider === 'smtp') {
        if (!smtpHost || isPlaceholderValue(smtpHost)) missingVars.push('SMTP_HOST');
        if (!smtpUser || isPlaceholderValue(smtpUser)) missingVars.push('SMTP_USER');
        if (!smtpPass || isPlaceholderValue(smtpPass)) missingVars.push('SMTP_PASS');
      } else {
        missingVars.push('RESEND_API_KEY');
      }
      issues.push('No live email OTP transport is configured for production (Resend or SMTP).');
    }
  }

  const ready = isProduction ? hasHmacSecret && hasEmailFrom && hasLiveTransport : true;

  return {
    ready,
    isProduction,
    provider: activeProvider,
    hasHmacSecret,
    hasEmailFrom,
    hasLiveTransport,
    missingVars,
    issues,
  };
}

export function isOtpEmailConfigured(env = process.env) {
  return validateEmailOtpConfig(env).ready;
}

export function logStartupOtpReadiness(env = process.env) {
  const status = validateEmailOtpConfig(env);
  if (!status.isProduction) {
    logger.info(`[OtpReadiness] Non-production OTP mode active (provider=${status.provider}).`);
    return status;
  }

  if (status.ready) {
    logger.info(`[OtpReadiness] Production Email OTP verified (provider=${status.provider}).`);
  } else {
    logger.error(
      `[OtpReadiness] Production Email OTP is NOT ready. Missing/invalid configuration: ${status.missingVars.join(', ') || status.issues.join(' ')}`
    );
  }
  return status;
}

/**
 * Registers an in-memory OTP sink exclusively in non-production environments
 * so automated tests can inspect delivered OTPs without logging secrets.
 *
 * @param {((payload: { toEmail: string, otp: string, maskedEmail: string, provider: string }) => void) | null} sinkFn
 */
export function registerDevTestOtpSink(sinkFn) {
  if (process.env.NODE_ENV === 'production') {
    return;
  }
  nonProdOtpSink = typeof sinkFn === 'function' ? sinkFn : null;
}

/**
 * Generates a cryptographically secure 6-digit numeric OTP.
 *
 * @returns {string}
 */
export function generateSixDigitOtp() {
  return crypto.randomInt(100000, 1000000).toString();
}

/**
 * Resolves the HMAC secret used for OTP hashing.
 * Prefers `OTP_HMAC_SECRET`; falls back safely only via key derivation when unset.
 *
 * @returns {string | Buffer}
 */
function resolveOtpHmacKey() {
  const configured = (process.env.OTP_HMAC_SECRET || process.env.OTP_SECRET || '').trim();
  if (configured && !isPlaceholderValue(configured)) {
    return configured;
  }

  if (process.env.NODE_ENV === 'production') {
    const err = new Error('OTP_HMAC_SECRET is not configured in production.');
    err.statusCode = 500;
    err.code = 'OTP_SECRET_NOT_CONFIGURED';
    throw err;
  }

  const fallbackBase = (process.env.JWT_ACCESS_SECRET || '').trim();
  if (fallbackBase) {
    return crypto.createHmac('sha256', fallbackBase).update('streamvibe-otp-hmac-key').digest();
  }

  return 'streamvibe-dev-fallback-otp-hmac-secret';
}

/**
 * Computes an HMAC-SHA256 digest of a 6-digit OTP bound to a unique challenge salt/hash.
 *
 * @param {string} otp
 * @param {string} challengeSalt
 * @returns {string}
 */
export function hashOtpCode(otp, challengeSalt) {
  if (!otp || typeof otp !== 'string' || !challengeSalt || typeof challengeSalt !== 'string') {
    throw new Error('OTP and challenge salt are required for hashing.');
  }
  return crypto
    .createHmac('sha256', resolveOtpHmacKey())
    .update(`${challengeSalt}:${otp.trim()}`)
    .digest('hex');
}

/**
 * Constant-time HMAC-SHA256 verification for submitted OTP codes.
 *
 * @param {string} candidateOtp
 * @param {string} storedOtpHash
 * @param {string} challengeSalt
 * @returns {boolean}
 */
export function verifyOtpCodeConstantTime(candidateOtp, storedOtpHash, challengeSalt) {
  if (
    !candidateOtp ||
    typeof candidateOtp !== 'string' ||
    !storedOtpHash ||
    typeof storedOtpHash !== 'string' ||
    !challengeSalt
  ) {
    return false;
  }
  const clean = candidateOtp.trim();
  if (!/^\d{6}$/.test(clean)) {
    return false;
  }

  const computedHash = hashOtpCode(clean, challengeSalt);
  if (computedHash.length !== storedOtpHash.length) {
    return false;
  }
  return crypto.timingSafeEqual(Buffer.from(computedHash, 'utf8'), Buffer.from(storedOtpHash, 'utf8'));
}

/**
 * Masks an email address safely before exposing it in OTP challenge responses.
 * Example: "balaji.dev@gmail.com" -> "ba***@gmail.com".
 *
 * @param {string} email
 * @returns {string}
 */
export function maskEmailAddress(email) {
  if (!email || typeof email !== 'string' || !email.includes('@')) {
    return '***';
  }
  const [localPart, domain] = email.trim().split('@');
  if (!domain) return '***';
  if (localPart.length <= 2) {
    return `${localPart[0] || '*'}***@${domain}`;
  }
  return `${localPart.slice(0, 2)}***@${domain}`;
}

function buildOtpEmailHtml({ displayName, otp, expiresMinutes, deviceLabel, locationText }) {
  const safeName = String(displayName || 'StreamVibe User').replace(/[<>&"]/g, '');
  const safeDevice = String(deviceLabel || 'Unrecognized device').replace(/[<>&"]/g, '');
  const safeLoc = String(locationText || 'Unavailable').replace(/[<>&"]/g, '');
  return `
    <div style="font-family:Inter,Arial,sans-serif;max-width:520px;margin:0 auto;padding:24px;background:#0B0B0F;color:#F4F4F5;border-radius:16px;border:1px solid #23232C;">
      <h2 style="margin:0 0 12px;color:#FF3038;">StreamVibe Security Verification</h2>
      <p style="margin:0 0 16px;font-size:14px;line-height:1.5;color:#D4D4D8;">
        Hi ${safeName}, we noticed a sign-in from an unfamiliar device or location and require a verification code before granting access.
      </p>
      <div style="background:#17171D;border:1px solid #272732;border-radius:12px;padding:18px;text-align:center;margin-bottom:16px;">
        <div style="font-size:12px;letter-spacing:1px;text-transform:uppercase;color:#A1A1AA;margin-bottom:6px;">Your One-Time Code</div>
        <div style="font-size:32px;font-weight:800;letter-spacing:8px;color:#FFFFFF;">${otp}</div>
      </div>
      <p style="margin:0 0 8px;font-size:12px;color:#A1A1AA;">Device: <strong style="color:#E4E4E7;">${safeDevice}</strong></p>
      <p style="margin:0 0 16px;font-size:12px;color:#A1A1AA;">Approximate Location: <strong style="color:#E4E4E7;">${safeLoc}</strong></p>
      <p style="margin:0;font-size:12px;color:#71717A;">
        This code expires in ${expiresMinutes} minutes and can only be used once. If you did not attempt to sign in, change your password immediately.
      </p>
    </div>
  `.trim();
}

function buildOtpEmailText({ displayName, otp, expiresMinutes, deviceLabel, locationText }) {
  return [
    `Hi ${displayName || 'StreamVibe User'},`,
    '',
    `Your StreamVibe login verification code is: ${otp}`,
    `Expires in: ${expiresMinutes} minutes (single-use).`,
    `Device: ${deviceLabel || 'Unrecognized device'}`,
    `Approximate location: ${locationText || 'Unavailable'}`,
    '',
    'If you did not initiate this sign-in, please secure your account immediately.',
  ].join('\n');
}

function getOrCreateSmtpTransporter() {
  if (smtpTransporter) {
    return smtpTransporter;
  }

  const host = (process.env.SMTP_HOST || '').trim();
  const port = Number.parseInt(process.env.SMTP_PORT || '587', 10);
  const secure = String(process.env.SMTP_SECURE || '').toLowerCase() === 'true' || port === 465;
  const user = (process.env.SMTP_USER || '').trim();
  const pass = (process.env.SMTP_PASS || '').trim();

  if (!host || !user || !pass) {
    return null;
  }

  smtpTransporter = nodemailer.createTransport({
    host,
    port,
    secure,
    auth: { user, pass },
  });
  return smtpTransporter;
}

/**
 * Delivers an email OTP via configured Resend API, SMTP (Nodemailer), or a safe non-production mock adapter.
 * Never logs or persists plaintext OTPs in production.
 *
 * @param {{
 *   toEmail: string,
 *   displayName?: string,
 *   otp: string,
 *   expiresMinutes?: number,
 *   deviceLabel?: string,
 *   locationText?: string,
 *   adapter?: Function
 * }} params
 * @returns {Promise<{ delivered: boolean, provider: string, messageId?: string }>}
 */
export async function deliverEmailOtp({
  toEmail,
  displayName = '',
  otp,
  expiresMinutes = 10,
  deviceLabel = '',
  locationText = '',
  adapter = null,
}) {
  if (!toEmail || !otp) {
    throw new Error('Recipient email and OTP code are required for delivery.');
  }

  const maskedEmail = maskEmailAddress(toEmail);
  const subject = 'Your StreamVibe login verification code';
  const html = buildOtpEmailHtml({ displayName, otp, expiresMinutes, deviceLabel, locationText });
  const text = buildOtpEmailText({ displayName, otp, expiresMinutes, deviceLabel, locationText });
  const from = (process.env.EMAIL_FROM || 'StreamVibe Security <no-reply@streamvibe.local>').trim();

  // Optional injected adapter (for isolated unit testing)
  if (typeof adapter === 'function') {
    const customRes = await adapter({ toEmail, from, subject, html, text, otp });
    return { delivered: true, provider: 'custom', messageId: customRes?.id || null };
  }

  const preferredProvider = (process.env.EMAIL_OTP_PROVIDER || '').trim().toLowerCase();
  const resendApiKey = (process.env.RESEND_API_KEY || '').trim();
  const isProd = process.env.NODE_ENV === 'production';

  if (isProd && !isValidSenderFromHeader(process.env.EMAIL_FROM || '')) {
    logger.error(`[OtpDelivery] Invalid or missing EMAIL_FROM in production for ${maskedEmail}`);
    const err = new Error('Email verification service is temporarily unavailable.');
    err.statusCode = 503;
    err.code = 'EMAIL_OTP_UNAVAILABLE';
    throw err;
  }

  // 1. Resend HTTP API adapter
  if (
    (preferredProvider === 'resend' || (!preferredProvider && resendApiKey)) &&
    resendApiKey &&
    !isPlaceholderValue(resendApiKey)
  ) {
    let res;
    try {
      res = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${resendApiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          from,
          to: [toEmail],
          subject,
          html,
          text,
        }),
        signal: AbortSignal.timeout(10000),
      });
    } catch (networkErr) {
      logger.error(`[OtpDelivery] Resend network failure for ${maskedEmail}: ${networkErr?.name || 'FetchError'}`);
      const error = new Error('Failed to connect to email verification provider.');
      error.statusCode = 502;
      error.code = 'EMAIL_OTP_DELIVERY_FAILED';
      throw error;
    }

    if (!res.ok) {
      logger.error(`[OtpDelivery] Resend delivery failed for ${maskedEmail}: HTTP ${res.status}`);
      const error = new Error(`Failed to send verification email (${res.status || 'provider error'}).`);
      error.statusCode = 502;
      error.code = 'EMAIL_OTP_DELIVERY_FAILED';
      throw error;
    }

    const payload = await res.json().catch(() => ({}));
    logger.info(`[OtpDelivery] Sent email OTP via Resend to ${maskedEmail}`);
    return { delivered: true, provider: 'resend', messageId: payload?.id || null };
  }

  // 2. SMTP adapter via Nodemailer
  const transporter = preferredProvider !== 'mock' && preferredProvider !== 'disabled' ? getOrCreateSmtpTransporter() : null;
  if (transporter && preferredProvider !== 'resend') {
    const info = await transporter.sendMail({
      from,
      to: toEmail,
      subject,
      html,
      text,
    });
    logger.info(`[OtpDelivery] Sent email OTP via SMTP to ${maskedEmail}`);
    return { delivered: true, provider: 'smtp', messageId: info?.messageId || null };
  }

  // 3. Safe development/test mock adapter (STRICTLY forbidden in production)
  if (isProd) {
    logger.error(`[OtpDelivery] No live email OTP provider configured in production for ${maskedEmail}`);
    const err = new Error('Email verification service is temporarily unavailable.');
    err.statusCode = 503;
    err.code = 'EMAIL_OTP_UNAVAILABLE';
    throw err;
  }

  if (nonProdOtpSink) {
    nonProdOtpSink({ toEmail, otp, maskedEmail, provider: 'mock' });
  }
  logger.info(`[OtpDelivery] Mock email OTP dispatched to ${maskedEmail} (non-production mode)`);
  return {
    delivered: true,
    provider: 'mock',
    messageId: `mock_${crypto.randomBytes(6).toString('hex')}`,
  };
}
