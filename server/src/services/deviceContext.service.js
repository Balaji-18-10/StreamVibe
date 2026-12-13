import net from 'net';
import { UAParser } from 'ua-parser-js';
import geoip from 'geoip-lite';
import { DEVICE_TYPE_VALUES } from '../utils/loginSecurityHelpers.js';

const DESKTOP_OS_REGEX = /windows|mac\s?os|linux|ubuntu|debian|fedora|chrome\s?os|freebsd|openbsd/i;

/**
 * Checks whether a normalized IPv4 or IPv6 address is private, loopback, or link-local.
 *
 * @param {string} ip
 * @returns {boolean}
 */
export function isPrivateOrLoopbackIp(ip) {
  if (!ip || typeof ip !== 'string') return true;
  if (ip === '127.0.0.1' || ip === '::1' || ip === '0.0.0.0') return true;

  if (net.isIPv4(ip)) {
    const parts = ip.split('.').map(Number);
    if (parts[0] === 10) return true;
    if (parts[0] === 127) return true;
    if (parts[0] === 169 && parts[1] === 254) return true;
    if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
    if (parts[0] === 192 && parts[1] === 168) return true;
    if (parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127) return true;
    return false;
  }

  const lower = ip.toLowerCase();
  if (lower.startsWith('fc') || lower.startsWith('fd') || lower.startsWith('fe80:')) {
    return true;
  }
  return false;
}

/**
 * Normalizes an IP address string (stripping IPv6-mapped IPv4 prefix and validating syntax).
 *
 * @param {string} rawIp
 * @returns {string}
 */
export function normalizeIpAddress(rawIp) {
  if (!rawIp || typeof rawIp !== 'string') {
    return '';
  }

  let candidate = rawIp.trim();
  if (!candidate) return '';

  // Strip IPv6 brackets like [::1]:5000
  if (candidate.startsWith('[')) {
    const closingIdx = candidate.indexOf(']');
    if (closingIdx > 1) {
      candidate = candidate.slice(1, closingIdx);
    }
  }

  // Strip IPv4-mapped IPv6 prefix ::ffff:203.0.113.10
  if (candidate.toLowerCase().startsWith('::ffff:')) {
    const v4Candidate = candidate.slice(7);
    if (net.isIPv4(v4Candidate)) {
      candidate = v4Candidate;
    }
  }

  // Strip trailing IPv4 port if present (e.g. 203.0.113.10:54321)
  const colonCount = (candidate.match(/:/g) || []).length;
  if (colonCount === 1 && /^\d+\.\d+\.\d+\.\d+:\d+$/.test(candidate)) {
    candidate = candidate.split(':')[0];
  }

  return net.isIP(candidate) ? candidate : '';
}

/**
 * Extracts the authoritative client IP strictly from Express's `req.ip`
 * (which honors `app.set('trust proxy', ...)` without trusting arbitrary client headers).
 *
 * @param {import('express').Request | null | undefined} req
 * @returns {string}
 */
export function extractAuthoritativeIp(req) {
  if (!req || typeof req !== 'object') {
    return '';
  }
  // Never trust arbitrary x-client-ip / x-real-ip / raw x-forwarded-for overrides
  const raw = typeof req.ip === 'string' && req.ip ? req.ip : req.socket?.remoteAddress || '';
  return normalizeIpAddress(raw);
}

/**
 * Parses User-Agent (and optional sanitized `sec-ch-ua-model` hint when available)
 * into structured browser, OS, and device metadata.
 *
 * @param {string} [userAgent='']
 * @param {string} [clientModelHint='']
 * @returns {{
 *   browser: { name: string, version: string },
 *   os: { name: string, version: string },
 *   device: { type: string, model: string }
 * }}
 */
export function parseUserAgentContext(userAgent = '', clientModelHint = '') {
  const uaString = typeof userAgent === 'string' ? userAgent.trim() : '';
  const sanitizedHint =
    typeof clientModelHint === 'string'
      ? clientModelHint.replace(/^["']|["']$/g, '').trim().slice(0, 80)
      : '';

  if (!uaString) {
    return {
      browser: { name: 'Unknown', version: '' },
      os: { name: 'Unknown', version: '' },
      device: { type: 'unknown', model: sanitizedHint || '' },
    };
  }

  const parser = new UAParser(uaString);
  const parsed = parser.getResult();

  const browserName = parsed.browser?.name?.trim() || 'Unknown';
  const browserVersion = parsed.browser?.version?.trim() || '';

  const osName = parsed.os?.name?.trim() || 'Unknown';
  const osVersion = parsed.os?.version?.trim() || '';

  let deviceType = (parsed.device?.type || '').trim().toLowerCase();
  if (!deviceType) {
    if (DESKTOP_OS_REGEX.test(osName) || browserName !== 'Unknown') {
      deviceType = 'desktop';
    } else {
      deviceType = 'unknown';
    }
  }
  if (!DEVICE_TYPE_VALUES.includes(deviceType)) {
    deviceType = 'unknown';
  }

  const vendorModel = [parsed.device?.vendor, parsed.device?.model]
    .filter((part) => typeof part === 'string' && part.trim())
    .join(' ')
    .trim();

  const deviceModel = vendorModel || sanitizedHint || '';

  return {
    browser: { name: browserName, version: browserVersion },
    os: { name: osName, version: osVersion },
    device: { type: deviceType, model: deviceModel },
  };
}

/**
 * Resolves approximate geolocation from a normalized public IP using geoip-lite.
 * Never trusts client-supplied location headers and degrades gracefully when unavailable.
 *
 * @param {string} ipAddress
 * @param {{ geoLookup?: (ip: string) => object | null }} [options={}]
 * @returns {{
 *   city: string,
 *   state: string,
 *   country: string,
 *   approximateLocation: string,
 *   latitude: number | null,
 *   longitude: number | null,
 *   available: boolean
 * }}
 */
export function lookupIpLocation(ipAddress, options = {}) {
  const unavailable = {
    city: 'Unknown',
    state: 'Unknown',
    country: 'Unknown',
    approximateLocation: 'Unavailable',
    latitude: null,
    longitude: null,
    available: false,
  };

  if (!ipAddress || isPrivateOrLoopbackIp(ipAddress)) {
    return unavailable;
  }

  try {
    const lookupFn = typeof options.geoLookup === 'function' ? options.geoLookup : geoip.lookup;
    const record = lookupFn(ipAddress);
    if (!record || typeof record !== 'object') {
      return unavailable;
    }

    const city = typeof record.city === 'string' && record.city.trim() ? record.city.trim() : 'Unknown';
    const state =
      typeof record.region === 'string' && record.region.trim() ? record.region.trim() : 'Unknown';
    const country =
      typeof record.country === 'string' && record.country.trim() ? record.country.trim() : 'Unknown';

    const locationParts = [
      city !== 'Unknown' ? city : null,
      state !== 'Unknown' ? state : null,
      country !== 'Unknown' ? country : null,
    ].filter(Boolean);

    const latitude = Array.isArray(record.ll) && Number.isFinite(record.ll[0]) ? record.ll[0] : null;
    const longitude = Array.isArray(record.ll) && Number.isFinite(record.ll[1]) ? record.ll[1] : null;

    return {
      city,
      state,
      country,
      approximateLocation: locationParts.length > 0 ? locationParts.join(', ') : 'Unavailable',
      latitude,
      longitude,
      available: locationParts.length > 0 || (latitude !== null && longitude !== null),
    };
  } catch {
    return unavailable;
  }
}

/**
 * Formats a concise human-readable device label from parsed UA metadata.
 *
 * @param {{ browser?: { name?: string }, os?: { name?: string }, device?: { model?: string } }} context
 * @returns {string}
 */
export function buildDeviceLabel(context = {}) {
  const browserName = context.browser?.name || 'Unknown Browser';
  const osName = context.os?.name || 'Unknown OS';
  const modelSuffix = context.device?.model ? ` (${context.device.model})` : '';
  return `${browserName} on ${osName}${modelSuffix}`.slice(0, 150);
}

/**
 * Extracts normalized client IP, parsed UA context, and server-side IP geolocation from an Express request.
 *
 * @param {import('express').Request | null | undefined} req
 * @param {{ geoLookup?: (ip: string) => object | null, now?: Date }} [options={}]
 */
export function extractDeviceContext(req, options = {}) {
  const headers = req?.headers && typeof req.headers === 'object' ? req.headers : {};
  const userAgent = typeof headers['user-agent'] === 'string' ? headers['user-agent'] : '';
  const modelHint = typeof headers['sec-ch-ua-model'] === 'string' ? headers['sec-ch-ua-model'] : '';

  const ipAddress = extractAuthoritativeIp(req);
  const uaContext = parseUserAgentContext(userAgent, modelHint);
  const location = lookupIpLocation(ipAddress, options);

  return {
    ipAddress,
    browser: uaContext.browser,
    os: uaContext.os,
    device: uaContext.device,
    location,
    deviceLabel: buildDeviceLabel(uaContext),
    timestamp: options.now instanceof Date ? options.now : new Date(),
  };
}
