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

export default {
  loadEnv,
  getGoogleClientId,
  getGoogleClientSecret,
  isGoogleAuthConfigured,
};
