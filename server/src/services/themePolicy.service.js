import { APP_TIMEZONE } from '../config/downloadEntitlement.config.js';

export const VALID_THEME_PREFERENCES = Object.freeze(['auto', 'light', 'dark']);
export const VALID_ACTIVE_THEMES = Object.freeze(['light', 'dark']);

/**
 * Extracts the wall-clock hour (0-23) and minute (0-59) in Asia/Kolkata.
 *
 * @param {Date | string | number} [dateInput=new Date()]
 * @returns {{ hour: number, minute: number, timeString: string, timezone: string }}
 */
export function getKolkataTimeParts(dateInput = new Date()) {
  const date = dateInput instanceof Date ? dateInput : new Date(dateInput);
  if (Number.isNaN(date.getTime())) {
    throw new Error('Invalid date provided for Kolkata theme evaluation.');
  }

  const formatter = new Intl.DateTimeFormat('en-GB', {
    timeZone: APP_TIMEZONE,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });

  const parts = formatter.formatToParts(date);
  const hourPart = parts.find((p) => p.type === 'hour')?.value ?? '00';
  const minutePart = parts.find((p) => p.type === 'minute')?.value ?? '00';

  const hour = Number.parseInt(hourPart, 10) % 24;
  const minute = Number.parseInt(minutePart, 10);

  return {
    hour,
    minute,
    timeString: `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`,
    timezone: APP_TIMEZONE,
  };
}

/**
 * Evaluates the automatic StreamVibe theme based on Asia/Kolkata local time:
 * - 05:00 inclusive through 11:59 (before 12:00) -> 'light'
 * - 12:00 inclusive through 04:59 -> 'dark'
 *
 * @param {Date | string | number} [dateInput=new Date()]
 * @returns {'light' | 'dark'}
 */
export function getAutomaticThemeForTime(dateInput = new Date()) {
  const { hour } = getKolkataTimeParts(dateInput);
  return hour >= 5 && hour < 12 ? 'light' : 'dark';
}

/**
 * Normalizes a user's themePreference into `'auto'`, `'light'`, or `'dark'`.
 *
 * @param {string} [preference='auto']
 * @returns {'auto' | 'light' | 'dark'}
 */
export function normalizeThemePreference(preference) {
  if (!preference || typeof preference !== 'string') {
    return 'auto';
  }
  const clean = preference.trim().toLowerCase();
  return VALID_THEME_PREFERENCES.includes(clean) ? clean : 'auto';
}

/**
 * Resolves the effective active theme (`'light'` or `'dark'`) honoring manual overrides
 * and falling back to the Asia/Kolkata time-based schedule when `themePreference === 'auto'`.
 *
 * @param {{ themePreference?: string, date?: Date | string | number }} [options={}]
 * @returns {{
 *   themePreference: 'auto' | 'light' | 'dark',
 *   activeTheme: 'light' | 'dark',
 *   source: 'manual' | 'auto_schedule',
 *   isManualOverride: boolean,
 *   kolkataTime: string,
 *   timezone: string
 * }}
 */
export function resolveTheme(options = {}) {
  const preference = normalizeThemePreference(options.themePreference);
  const kolkata = getKolkataTimeParts(options.date ?? new Date());

  if (preference === 'light' || preference === 'dark') {
    return {
      themePreference: preference,
      activeTheme: preference,
      source: 'manual',
      isManualOverride: true,
      kolkataTime: kolkata.timeString,
      timezone: kolkata.timezone,
    };
  }

  return {
    themePreference: 'auto',
    activeTheme: getAutomaticThemeForTime(options.date ?? new Date()),
    source: 'auto_schedule',
    isManualOverride: false,
    kolkataTime: kolkata.timeString,
    timezone: kolkata.timezone,
  };
}
