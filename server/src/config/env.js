import dotenv from 'dotenv';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Candidate locations for server/.env
const CANDIDATE_PATHS = [
  path.resolve(__dirname, '../../.env'), // E:\Youtube Clone\server\.env
  path.resolve(process.cwd(), 'server/.env'),
  path.resolve(process.cwd(), '.env'),
];

export const getEnvFilePath = () => {
  for (const candidate of CANDIDATE_PATHS) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return path.resolve(__dirname, '../../.env');
};

/**
 * Loads environment variables from the server/.env file.
 * Supports force reload to pick up changes made while the server is running.
 */
export const loadEnv = (forceReload = false) => {
  const envPath = getEnvFilePath();
  if (fs.existsSync(envPath)) {
    dotenv.config({ path: envPath, override: forceReload });
  }
};

// Initial load on module evaluation
loadEnv();

/**
 * Safely sanitizes an environment variable value by trimming
 * and removing surrounding quotes or stray carriage returns.
 */
const sanitizeEnvVal = (val) => {
  if (!val || typeof val !== 'string') return '';
  return val.trim().replace(/^["']|["']$/g, '').trim();
};

/**
 * Retrieves the Google Client ID.
 * If not yet in memory, attempts an on-demand reload from server/.env.
 */
export const getGoogleClientId = () => {
  let val = sanitizeEnvVal(process.env.GOOGLE_CLIENT_ID);
  if (!val) {
    loadEnv(true);
    val = sanitizeEnvVal(process.env.GOOGLE_CLIENT_ID);
  }
  return val;
};

/**
 * Retrieves the Google Client Secret.
 * If not yet in memory, attempts an on-demand reload from server/.env.
 */
export const getGoogleClientSecret = () => {
  let val = sanitizeEnvVal(process.env.GOOGLE_CLIENT_SECRET);
  if (!val) {
    loadEnv(true);
    val = sanitizeEnvVal(process.env.GOOGLE_CLIENT_SECRET);
  }
  return val;
};

/**
 * Checks whether Google OAuth is properly configured.
 */
export const isGoogleAuthConfigured = () => {
  return Boolean(getGoogleClientId());
};

/**
 * Parses comma-separated allowed frontend origins from CLIENT_URL.
 *
 * @param {NodeJS.ProcessEnv} [env=process.env]
 * @returns {string[]}
 */
export const parseAllowedOrigins = (env = process.env) => {
  const raw = env.CLIENT_URL || (env.NODE_ENV !== 'production' ? 'http://localhost:5173' : '');
  return String(raw)
    .split(',')
    .map((origin) => origin.trim().replace(/\/$/, ''))
    .filter(Boolean);
};

/**
 * Evaluates whether an Origin header is permitted by StreamVibe CORS policy.
 * Never permits wildcard `*` or unconfigured wildcard domains in production.
 *
 * @param {string | undefined | null} origin
 * @param {NodeJS.ProcessEnv} [env=process.env]
 * @returns {boolean}
 */
export const isOriginAllowed = (origin, env = process.env) => {
  if (!origin) return true;
  const normalized = String(origin).trim().replace(/\/$/, '');
  const isProd = env.NODE_ENV === 'production';
  const allowedOrigins = parseAllowedOrigins(env);

  if (allowedOrigins.includes(normalized)) {
    return true;
  }

  if (!isProd) {
    if (allowedOrigins.includes('*')) return true;
    if (/^https?:\/\/localhost(:\d+)?$/.test(normalized)) return true;
    if (/^https?:\/\/127\.0\.0\.1(:\d+)?$/.test(normalized)) return true;
  }

  // Optional explicit opt-in for ephemeral Vercel preview URLs without enabling wildcard origins by default
  if (env.ALLOW_VERCEL_PREVIEW_CORS === 'true' && /^https:\/\/[a-z0-9-]+\.vercel\.app$/.test(normalized)) {
    return true;
  }

  return false;
};

/**
 * Resolves a single canonical primary frontend origin from `CLIENT_URL` for email links
 * (e.g. password reset URLs), safely handling comma-separated `CLIENT_URL` allowlists.
 *
 * @param {NodeJS.ProcessEnv} [env=process.env]
 * @returns {string}
 */
export const getPrimaryClientUrl = (env = process.env) => {
  const candidates = parseAllowedOrigins(env).filter(
    (origin) => /^https?:\/\//i.test(origin) && !origin.includes('*')
  );
  if (candidates.length === 0) {
    return 'http://localhost:5173';
  }
  const nonLocalOrigin = candidates.find(
    (origin) => !/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin)
  );
  return nonLocalOrigin || candidates[0];
};

export default {
  loadEnv,
  getGoogleClientId,
  getGoogleClientSecret,
  isGoogleAuthConfigured,
  parseAllowedOrigins,
  getPrimaryClientUrl,
  isOriginAllowed,
};
