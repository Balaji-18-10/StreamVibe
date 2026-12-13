import dns from 'dns';
import dotenv from 'dotenv';
import mongoose from 'mongoose';

dotenv.config();
dns.setServers(['8.8.8.8', '1.1.1.1']);

import app from './src/app.js';
import { connectDB } from './src/config/db.js';
import User from './src/models/User.model.js';
import Playlist from './src/models/Playlist.model.js';
import UserSession from './src/models/UserSession.model.js';
import TrustedDevice from './src/models/TrustedDevice.model.js';
import LoginAttempt from './src/models/LoginAttempt.model.js';
import {
  getAutomaticThemeForTime as serverAutoTheme,
  resolveTheme as serverResolveTheme,
} from './src/services/themePolicy.service.js';
import {
  GUEST_THEME_STORAGE_KEY,
  getKolkataTimeParts,
  getAutomaticThemeForTime,
  normalizeThemePreference,
  resolveTheme,
  getMsUntilNextKolkataTransition,
  getStoredGuestThemePreference,
  setStoredGuestThemePreference,
  applyThemeToDocument,
} from '../client/src/utils/theme.js';
import { useUIStore, registerAuthThemeHooks } from '../client/src/store/uiStore.js';

let passed = 0;
let failed = 0;

function assert(condition, name, detail = '') {
  if (condition) {
    console.log(`  ✅ [PASS] ${name}${detail ? ` (${detail})` : ''}`);
    passed++;
  } else {
    console.error(`  ❌ [FAIL] ${name}${detail ? ` — ${detail}` : ''}`);
    failed++;
  }
}

function createMemoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => {
      map.set(k, String(v));
    },
    removeItem: (k) => map.delete(k),
    clear: () => map.clear(),
  };
}

function createMockDocument() {
  const classes = new Set();
  const attrs = {};
  const metaAttrs = { name: 'theme-color', content: '#0B0B0F' };
  const root = {
    classList: {
      add: (c) => classes.add(c),
      remove: (...cs) => cs.forEach((c) => classes.delete(c)),
      contains: (c) => classes.has(c),
    },
    setAttribute: (k, v) => {
      attrs[k] = String(v);
    },
    getAttribute: (k) => attrs[k] ?? null,
    style: {},
  };
  const metaEl = {
    setAttribute: (k, v) => {
      metaAttrs[k] = String(v);
    },
    getAttribute: (k) => metaAttrs[k] ?? null,
  };
  return {
    documentElement: root,
    querySelector: (sel) => (sel === 'meta[name="theme-color"]' ? metaEl : null),
    _classes: classes,
    _attrs: attrs,
    _metaAttrs: metaAttrs,
  };
}

async function runPhaseDTests() {
  const runId = `t4d_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  const createdUserIds = [];
  let httpServer = null;
  let baseUrl = '';

  console.log('\n================================================================================');
  console.log('🎨  STREAMVIBE TASK 4 (PHASE D): COMPLETE LIGHT/DARK THEME ARCHITECTURE SUITE');
  console.log('================================================================================\n');

  try {
    // ─── TEST GROUP 1: Client & Server Asia/Kolkata Schedule Parity ──────────────
    console.log('--- 1. Asia/Kolkata Schedule & Boundary Parity ---');
    const boundaryCases = [
      { iso: '2026-06-15T04:59:00+05:30', expectedIst: '04:59', expectedTheme: 'dark' },
      { iso: '2026-06-15T05:00:00+05:30', expectedIst: '05:00', expectedTheme: 'light' },
      { iso: '2026-06-15T09:15:00+05:30', expectedIst: '09:15', expectedTheme: 'light' },
      { iso: '2026-06-15T11:59:00+05:30', expectedIst: '11:59', expectedTheme: 'light' },
      { iso: '2026-06-15T12:00:00+05:30', expectedIst: '12:00', expectedTheme: 'dark' },
      { iso: '2026-06-15T18:30:00+05:30', expectedIst: '18:30', expectedTheme: 'dark' },
      { iso: '2026-06-15T00:00:00+05:30', expectedIst: '00:00', expectedTheme: 'dark' },
    ];

    for (const tc of boundaryCases) {
      const date = new Date(tc.iso);
      const parts = getKolkataTimeParts(date);
      const clientTheme = getAutomaticThemeForTime(date);
      const serverTheme = serverAutoTheme(date);
      assert(
        parts.timeString === tc.expectedIst &&
          clientTheme === tc.expectedTheme &&
          serverTheme === tc.expectedTheme,
        `IST ${tc.expectedIst} resolves to ${tc.expectedTheme} on both client & server`,
        `ist=${parts.timeString}, client=${clientTheme}, server=${serverTheme}`
      );
    }

    assert(normalizeThemePreference('LIGHT') === 'light', 'Normalizes uppercase LIGHT -> light');
    assert(normalizeThemePreference('  Dark ') === 'dark', 'Normalizes padded Dark -> dark');
    assert(normalizeThemePreference('invalid-xyz') === 'auto', 'Normalizes unknown values -> auto');
    assert(normalizeThemePreference(null) === 'auto', 'Normalizes null -> auto');

    const manualLightAtNight = resolveTheme({
      themePreference: 'light',
      date: new Date('2026-06-15T22:00:00+05:30'),
    });
    assert(
      manualLightAtNight.activeTheme === 'light' && manualLightAtNight.source === 'manual',
      'Manual light overrides auto schedule at 22:00 IST'
    );

    const manualDarkAtMorning = resolveTheme({
      themePreference: 'dark',
      date: new Date('2026-06-15T08:00:00+05:30'),
    });
    assert(
      manualDarkAtMorning.activeTheme === 'dark' && manualDarkAtMorning.source === 'manual',
      'Manual dark overrides auto schedule at 08:00 IST'
    );

    const waitBeforeFive = getMsUntilNextKolkataTransition(new Date('2026-06-15T04:50:00+05:30'));
    assert(
      waitBeforeFive >= 10 * 60 * 1000 && waitBeforeFive <= 10 * 60 * 1000 + 2000,
      'getMsUntilNextKolkataTransition computes ~10m until 05:00 IST transition',
      `${waitBeforeFive}ms`
    );

    // ─── TEST GROUP 2: DOM Theme Application ───────────────────────────────────
    console.log('\n--- 2. DOM Class, Data-Attribute, Color-Scheme & Theme-Color Sync ---');
    const mockDoc = createMockDocument();
    applyThemeToDocument('light', mockDoc);
    assert(
      mockDoc.documentElement.classList.contains('light') &&
        !mockDoc.documentElement.classList.contains('dark') &&
        mockDoc.documentElement.getAttribute('data-theme') === 'light' &&
        mockDoc.documentElement.style.colorScheme === 'light' &&
        mockDoc._metaAttrs.content === '#F8FAFC',
      'applyThemeToDocument("light") sets .light class, data-theme=light, colorScheme, #F8FAFC'
    );

    applyThemeToDocument('dark', mockDoc);
    assert(
      mockDoc.documentElement.classList.contains('dark') &&
        !mockDoc.documentElement.classList.contains('light') &&
        mockDoc.documentElement.getAttribute('data-theme') === 'dark' &&
        mockDoc.documentElement.style.colorScheme === 'dark' &&
        mockDoc._metaAttrs.content === '#0B0B0F',
      'applyThemeToDocument("dark") switches back cleanly to dark tokens (#0B0B0F)'
    );

    // ─── TEST GROUP 3: uiStore Guest, Authenticated Sync, Transition & Rollback ──
    console.log('\n--- 3. uiStore State Management, Stale Storage Isolation & API Rollback ---');
    const guestStorage = createMemoryStorage();
    setStoredGuestThemePreference('light', guestStorage);
    assert(
      getStoredGuestThemePreference(guestStorage) === 'light' &&
        guestStorage.getItem(GUEST_THEME_STORAGE_KEY) === 'light',
      'Guest theme persisted to streamvibe_guest_theme_preference'
    );

    // Authenticated user profile with dark preference must ignore stale guest 'light' localStorage
    const store = useUIStore.getState();
    store.syncThemeFromAuth(
      { _id: 'u-auth-1', themePreference: 'dark' },
      { doc: mockDoc, storage: guestStorage, date: new Date('2026-06-15T09:00:00+05:30') }
    );
    assert(
      useUIStore.getState().themePreference === 'dark' &&
        useUIStore.getState().theme === 'dark' &&
        mockDoc.documentElement.getAttribute('data-theme') === 'dark' &&
        useUIStore.getState().isAuthenticatedThemeMode === true,
      'Authenticated user profile ("dark") overrides stale guest localStorage ("light")'
    );

    // Register hook and save profile via mock API
    let hookSyncedUser = null;
    registerAuthThemeHooks({ updateUser: (u) => { hookSyncedUser = u; } });

    const manualRes = await useUIStore.getState().setThemePreference('light', {
      doc: mockDoc,
      storage: guestStorage,
      date: new Date('2026-06-15T21:00:00+05:30'),
      saveProfile: async ({ themePreference }) => ({
        data: { data: { user: { _id: 'u-auth-1', themePreference, activeTheme: 'light' } } },
      }),
    });
    assert(
      manualRes.success === true &&
        manualRes.activeTheme === 'light' &&
        hookSyncedUser?.themePreference === 'light' &&
        useUIStore.getState().theme === 'light',
      'setThemePreference("light") updates DOM, store, and auth user hook immediately'
    );

    // API failure rollback test
    const rollbackRes = await useUIStore.getState().setThemePreference('dark', {
      doc: mockDoc,
      storage: guestStorage,
      date: new Date('2026-06-15T21:00:00+05:30'),
      saveProfile: async () => {
        throw { response: { data: { message: 'Simulated profile save outage' } } };
      },
    });
    assert(
      rollbackRes.success === false &&
        rollbackRes.rolledBackTo === 'light' &&
        useUIStore.getState().themePreference === 'light' &&
        useUIStore.getState().theme === 'light' &&
        mockDoc.documentElement.getAttribute('data-theme') === 'light' &&
        useUIStore.getState().themeError === 'Simulated profile save outage',
      'Backend failure cleanly rolls back store AND DOM to previous saved preference ("light")'
    );

    // Switch back to 'auto' and test IST boundary timer refresh
    await useUIStore.getState().setThemePreference('auto', {
      doc: mockDoc,
      storage: guestStorage,
      date: new Date('2026-06-15T09:30:00+05:30'),
      saveProfile: async ({ themePreference }) => ({
        data: { data: { user: { _id: 'u-auth-1', themePreference, activeTheme: 'light' } } },
      }),
    });
    assert(
      useUIStore.getState().themePreference === 'auto' && useUIStore.getState().theme === 'light',
      'Auto mode at 09:30 IST resolves to light'
    );

    useUIStore.getState().refreshAutoTheme({
      doc: mockDoc,
      date: new Date('2026-06-15T12:00:05+05:30'),
    });
    assert(
      useUIStore.getState().theme === 'dark' &&
        mockDoc.documentElement.getAttribute('data-theme') === 'dark',
      'refreshAutoTheme switches from light -> dark when IST clock crosses 12:00 PM'
    );

    // Logout restores guest localStorage preference ('light' was stored earlier)
    useUIStore.getState().syncThemeFromAuth(null, { doc: mockDoc, storage: guestStorage });
    assert(
      useUIStore.getState().isAuthenticatedThemeMode === false &&
        useUIStore.getState().themePreference === 'light' &&
        useUIStore.getState().theme === 'light',
      'Logout falls back cleanly to persisted guest preference'
    );

    // ─── TEST GROUP 4: Live Backend MongoDB Theme Persistence & Sync ───────────
    console.log('\n--- 4. Live Backend API Profile Theme Sync & Cross-Session Persistence ---');
    await connectDB();
    await new Promise((resolve) => {
      httpServer = app.listen(0, '127.0.0.1', () => {
        const addr = httpServer.address();
        baseUrl = `http://127.0.0.1:${addr.port}/api/v1`;
        resolve();
      });
    });

    const api = async (path, options = {}) => {
      const res = await fetch(`${baseUrl}${path}`, options);
      const rawCookies =
        typeof res.headers.getSetCookie === 'function'
          ? res.headers.getSetCookie()
          : res.headers.get('set-cookie')
            ? [res.headers.get('set-cookie')]
            : [];
      const text = await res.text();
      let data = null;
      try {
        data = JSON.parse(text);
      } catch {
        data = { rawText: text };
      }
      return { status: res.status, rawCookies, data };
    };

    const testEmail = `${runId}_theme@streamvibe.test`;
    const testUsername = `${runId}_user`;
    const testPassword = 'ThemeTestPassword!123';

    const regRes = await api('/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'User-Agent': 'PhaseDTestBrowser/1.0' },
      body: JSON.stringify({
        username: testUsername,
        displayName: 'Theme Auditor',
        email: testEmail,
        password: testPassword,
      }),
    });

    const cookieHeader = regRes.rawCookies.map((c) => c.split(';')[0]).join('; ');
    const regUser = regRes.data?.data?.user;
    const accessToken = regRes.data?.data?.accessToken;
    if (regUser?._id) createdUserIds.push(regUser._id);

    const serverExpectedAuto = serverResolveTheme({ themePreference: 'auto' }).activeTheme;
    assert(
      regRes.status === 201 &&
        regUser?.themePreference === 'auto' &&
        regUser?.activeTheme === serverExpectedAuto &&
        Boolean(accessToken),
      'POST /auth/register returns default themePreference="auto" & IST-resolved activeTheme',
      `activeTheme=${regUser?.activeTheme}`
    );

    // Update to manual 'light'
    const patchLightRes = await api('/users/me/profile', {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify({ themePreference: 'light' }),
    });
    assert(
      patchLightRes.status === 200 &&
        patchLightRes.data?.data?.user?.themePreference === 'light' &&
        patchLightRes.data?.data?.user?.activeTheme === 'light',
      'PATCH /users/me/profile { themePreference: "light" } persists manual override'
    );

    // Verify /auth/me reflects saved preference
    const meRes = await api('/auth/me', {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    assert(
      meRes.status === 200 &&
        meRes.data?.data?.user?.themePreference === 'light' &&
        meRes.data?.data?.user?.activeTheme === 'light',
      'GET /auth/me returns persisted themePreference="light"'
    );

    // Fresh login on a second trusted session syncs the saved profile theme
    const login2Res = await api('/auth/login', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'PhaseDTestBrowser/1.0',
        ...(cookieHeader ? { Cookie: cookieHeader } : {}),
      },
      body: JSON.stringify({ email: testEmail, password: testPassword }),
    });
    assert(
      login2Res.status === 200 &&
        login2Res.data?.data?.user?.themePreference === 'light' &&
        login2Res.data?.data?.user?.activeTheme === 'light',
      'POST /auth/login syncs user saved themePreference="light" across sessions',
      `status=${login2Res.status}`
    );

    // Reject invalid preference cleanly
    const badPatchRes = await api('/users/me/profile', {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify({ themePreference: 'neon_purple' }),
    });
    assert(
      badPatchRes.status === 400,
      'PATCH /users/me/profile rejects invalid themePreference with HTTP 400'
    );

    // Update to manual 'dark', then back to 'auto'
    const patchDarkRes = await api('/users/me/profile', {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify({ themePreference: 'dark' }),
    });
    assert(
      patchDarkRes.status === 200 &&
        patchDarkRes.data?.data?.user?.themePreference === 'dark' &&
        patchDarkRes.data?.data?.user?.activeTheme === 'dark',
      'PATCH /users/me/profile { themePreference: "dark" } persists dark preference'
    );

    const patchAutoRes = await api('/users/me/profile', {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify({ themePreference: 'auto' }),
    });
    assert(
      patchAutoRes.status === 200 &&
        patchAutoRes.data?.data?.user?.themePreference === 'auto' &&
        patchAutoRes.data?.data?.user?.activeTheme === serverResolveTheme({ themePreference: 'auto' }).activeTheme,
      'PATCH /users/me/profile { themePreference: "auto" } restores IST schedule resolution'
    );

    // Verify public profile serializer includes themePreference & activeTheme
    const publicRes = await api(`/users/@${testUsername}`);
    assert(
      publicRes.status === 200 &&
        publicRes.data?.data?.channel?.themePreference === 'auto' &&
        ['light', 'dark'].includes(publicRes.data?.data?.channel?.activeTheme),
      'toPublicProfile exposes normalized themePreference and activeTheme cleanly'
    );
  } finally {
    if (createdUserIds.length > 0 && mongoose.connection.readyState === 1) {
      await Promise.all([
        Playlist.deleteMany({ owner: { $in: createdUserIds } }),
        UserSession.deleteMany({ userId: { $in: createdUserIds } }),
        TrustedDevice.deleteMany({ userId: { $in: createdUserIds } }),
        LoginAttempt.deleteMany({ userId: { $in: createdUserIds } }),
        User.deleteMany({ _id: { $in: createdUserIds } }),
      ]);
    }
    if (httpServer) {
      await new Promise((resolve) => httpServer.close(resolve));
    }
    if (mongoose.connection.readyState === 1) {
      await mongoose.disconnect();
    }
  }

  console.log('\n================================================================================');
  console.log(`PHASE D THEME TEST SUMMARY: ${passed} passed, ${failed} failed`);
  console.log('================================================================================\n');
  process.exit(failed > 0 ? 1 : 0);
}

runPhaseDTests().catch((err) => {
  console.error('Fatal Phase D test error:', err);
  process.exit(1);
});
