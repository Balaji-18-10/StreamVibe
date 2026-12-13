export const APP_TIMEZONE = 'Asia/Kolkata';
export const GUEST_THEME_STORAGE_KEY = 'streamvibe_guest_theme_preference';
export const AUTH_STORAGE_KEY = 'streamvibe-auth';

export const VALID_THEME_PREFERENCES = Object.freeze(['auto', 'light', 'dark']);
export const VALID_ACTIVE_THEMES = Object.freeze(['light', 'dark']);

/**
 * Extracts wall-clock hour (0-23) and minute (0-59) in Asia/Kolkata regardless of browser timezone.
 *
 * @param {Date | string | number} [dateInput=new Date()]
 * @returns {{ hour: number, minute: number, timeString: string, timezone: string }}
 */
export function getKolkataTimeParts(dateInput = new Date()) {
  const date = dateInput instanceof Date ? dateInput : new Date(dateInput);
  if (Number.isNaN(date.getTime())) {
    throw new Error('Invalid date provided for Asia/Kolkata theme evaluation.');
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
 * Mirrors server `themePolicy.service.js`:
 * - 05:00 inclusive through 11:59 (before 12:00) IST -> 'light'
 * - 12:00 inclusive through 04:59 IST -> 'dark'
 *
 * @param {Date | string | number} [dateInput=new Date()]
 * @returns {'light' | 'dark'}
 */
export function getAutomaticThemeForTime(dateInput = new Date()) {
  const { hour } = getKolkataTimeParts(dateInput);
  return hour >= 5 && hour < 12 ? 'light' : 'dark';
}

/**
 * Normalizes any theme preference input to `'auto' | 'light' | 'dark'`.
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
 * Resolves effective theme (`'light' | 'dark'`) from preference + Asia/Kolkata clock.
 *
 * @param {{ themePreference?: string, date?: Date | string | number }} [options={}]
 */
export function resolveTheme(options = {}) {
  const preference = normalizeThemePreference(options.themePreference);
  const evaluationDate = options.date ?? new Date();
  const kolkata = getKolkataTimeParts(evaluationDate);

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
    activeTheme: getAutomaticThemeForTime(evaluationDate),
    source: 'auto_schedule',
    isManualOverride: false,
    kolkataTime: kolkata.timeString,
    timezone: kolkata.timezone,
  };
}

/**
 * Computes milliseconds until the next 05:00 or 12:00 Asia/Kolkata theme transition (+1s buffer).
 *
 * @param {Date | string | number} [dateInput=new Date()]
 * @returns {number}
 */
export function getMsUntilNextKolkataTransition(dateInput = new Date()) {
  const { hour, minute } = getKolkataTimeParts(dateInput);
  const currentMinutes = hour * 60 + minute;

  let minutesUntilNext;
  if (currentMinutes < 5 * 60) {
    minutesUntilNext = 5 * 60 - currentMinutes;
  } else if (currentMinutes < 12 * 60) {
    minutesUntilNext = 12 * 60 - currentMinutes;
  } else {
    minutesUntilNext = 24 * 60 - currentMinutes + 5 * 60;
  }

  // Clamp cleanly to keep setTimeout within safe 32-bit bounds
  return Math.max(5000, Math.min(minutesUntilNext * 60 * 1000 + 1000, 12 * 60 * 60 * 1000));
}

export function getStoredGuestThemePreference(storage = typeof window !== 'undefined' ? window.localStorage : null) {
  if (!storage) return 'auto';
  try {
    return normalizeThemePreference(storage.getItem(GUEST_THEME_STORAGE_KEY));
  } catch {
    return 'auto';
  }
}

export function setStoredGuestThemePreference(preference, storage = typeof window !== 'undefined' ? window.localStorage : null) {
  const clean = normalizeThemePreference(preference);
  if (!storage) return clean;
  try {
    storage.setItem(GUEST_THEME_STORAGE_KEY, clean);
  } catch {
    // Ignore storage quota errors
  }
  return clean;
}

/**
 * Synchronizes `light` / `dark` class, `data-theme`, `color-scheme`, and `<meta name="theme-color">`
 * onto `document.documentElement`.
 *
 * @param {'light' | 'dark'} activeTheme
 * @param {Document | null} [doc]
 */
export function applyThemeToDocument(activeTheme, doc = typeof document !== 'undefined' ? document : null) {
  if (!doc?.documentElement) return;
  const resolved = activeTheme === 'light' ? 'light' : 'dark';
  const root = doc.documentElement;

  root.classList.remove('light', 'dark');
  root.classList.add(resolved);
  root.setAttribute('data-theme', resolved);
  if (root.style) {
    root.style.colorScheme = resolved;
  }

  const themeMeta = doc.querySelector?.('meta[name="theme-color"]');
  if (themeMeta) {
    themeMeta.setAttribute('content', resolved === 'light' ? '#F8FAFC' : '#0B0B0F');
  }
}
