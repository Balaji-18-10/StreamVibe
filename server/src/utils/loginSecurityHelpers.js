import crypto from 'crypto';

/**
 * Computes a deterministic SHA-256 hex digest for security tokens, session secrets,
 * device trust tokens, and OTP verification records.
 *
 * @param {string} rawValue
 * @param {string} [pepper='']
 * @returns {string}
 */
export function hashSecurityValue(rawValue, pepper = '') {
  if (!rawValue || typeof rawValue !== 'string') {
    throw new Error('Cannot hash an empty security value.');
  }
  const input = pepper ? `${pepper}:${rawValue}` : rawValue;
  return crypto.createHash('sha256').update(input).digest('hex');
}

/**
 * Generates a cryptographically strong random token and its SHA-256 hash.
 *
 * @param {number} [bytes=32]
 * @returns {{ rawToken: string, tokenHash: string }}
 */
export function generateHashedToken(bytes = 32) {
  const rawToken = crypto.randomBytes(bytes).toString('hex');
  return {
    rawToken,
    tokenHash: hashSecurityValue(rawToken),
  };
}

/**
 * Valid normalized device category values stored across auth security models.
 */
export const DEVICE_TYPE_VALUES = Object.freeze([
  'desktop',
  'mobile',
  'tablet',
  'console',
  'smarttv',
  'wearable',
  'embedded',
  'unknown',
]);

/**
 * Builds shared Mongoose subdocument definitions for browser, OS, device, and location metadata.
 * Kept as factory functions so Mongoose creates independent schema paths per model.
 */
export function createClientMetadataFields() {
  return {
    browser: {
      name: { type: String, default: 'Unknown', trim: true, maxlength: 80 },
      version: { type: String, default: '', trim: true, maxlength: 40 },
    },
    os: {
      name: { type: String, default: 'Unknown', trim: true, maxlength: 80 },
      version: { type: String, default: '', trim: true, maxlength: 40 },
    },
    device: {
      type: {
        type: String,
        enum: DEVICE_TYPE_VALUES,
        default: 'unknown',
      },
      model: { type: String, default: '', trim: true, maxlength: 100 },
    },
  };
}

export function createLocationMetadataField() {
  return {
    location: {
      city: { type: String, default: 'Unknown', trim: true, maxlength: 100 },
      state: { type: String, default: 'Unknown', trim: true, maxlength: 100 },
      country: { type: String, default: 'Unknown', trim: true, maxlength: 100 },
      approximateLocation: { type: String, default: 'Unavailable', trim: true, maxlength: 200 },
      latitude: { type: Number, default: null },
      longitude: { type: Number, default: null },
    },
  };
}
