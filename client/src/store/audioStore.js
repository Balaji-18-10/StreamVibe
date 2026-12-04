import { create } from 'zustand';

/**
 * Shared Audio Store — unified audio management across StreamVibe.
 * Ensures consistent mute, volume, and playback state across Watch, Shorts, and previews.
 */

// Helper to get initial volume (0 to 1) from localStorage
const getInitialVolume = () => {
  try {
    const saved = localStorage.getItem('streamvibe_player_volume');
    if (saved !== null) {
      const parsed = parseFloat(saved);
      if (!isNaN(parsed)) {
        return Math.max(0, Math.min(parsed, 1));
      }
    }
  } catch {
    // Ignore localStorage access errors
  }
  return 1;
};

// Helper to get initial mute state from localStorage
const getInitialMuted = () => {
  try {
    const saved = localStorage.getItem('streamvibe_player_muted');
    if (saved !== null) {
      return saved === 'true';
    }
  } catch {
    // Ignore localStorage access errors
  }
  return false;
};

export const useAudioStore = create((set, get) => {
  // Listen for storage events from other tabs/windows
  if (typeof window !== 'undefined') {
    window.addEventListener('storage', (e) => {
      if (e.key === 'streamvibe_player_volume' && e.newValue !== null) {
        const parsed = parseFloat(e.newValue);
        if (!isNaN(parsed)) {
          set({ volume: Math.max(0, Math.min(parsed, 1)) });
        }
      } else if (e.key === 'streamvibe_player_muted' && e.newValue !== null) {
        set({ isMuted: e.newValue === 'true' });
      }
    });
  }

  return {
    volume: getInitialVolume(),
    isMuted: getInitialMuted(),
    activePlayerId: null,
    userHasInteracted: false,

    // Set volume (0.0 to 1.0)
    setVolume: (newVolume) => {
      const clamped = Math.max(0, Math.min(newVolume, 1));
      const shouldUnmute = clamped > 0 && get().isMuted;
      
      try {
        localStorage.setItem('streamvibe_player_volume', String(clamped));
        if (shouldUnmute) {
          localStorage.setItem('streamvibe_player_muted', 'false');
        }
      } catch {}

      set({
        volume: clamped,
        isMuted: shouldUnmute ? false : get().isMuted,
        userHasInteracted: true,
      });
    },

    // Set mute state
    setIsMuted: (isMuted) => {
      try {
        localStorage.setItem('streamvibe_player_muted', String(isMuted));
      } catch {}

      set({ isMuted, userHasInteracted: true });
    },

    // Toggle mute
    toggleMute: () => {
      const currentlyMuted = get().isMuted;
      const nextMuted = !currentlyMuted;
      const currentVol = get().volume;
      const nextVol = nextMuted ? currentVol : (currentVol === 0 ? 1 : currentVol);

      try {
        localStorage.setItem('streamvibe_player_muted', String(nextMuted));
        localStorage.setItem('streamvibe_player_volume', String(nextVol));
      } catch {}

      set({
        isMuted: nextMuted,
        volume: nextVol,
        userHasInteracted: true,
      });
    },

    // Mark user interaction with audio
    setUserInteracted: () => {
      set({ userHasInteracted: true });
    },

    // Register active playing player to prevent multiple simultaneous audio sources
    registerActivePlayer: (playerId) => {
      const current = get().activePlayerId;
      if (current && current !== playerId) {
        // Dispatch event for previous player to pause
        if (typeof window !== 'undefined') {
          window.dispatchEvent(
            new CustomEvent('streamvibe:pause-other-players', {
              detail: { activePlayerId: playerId },
            })
          );
        }
      }
      set({ activePlayerId: playerId });
    },

    // Unregister player
    unregisterActivePlayer: (playerId) => {
      if (get().activePlayerId === playerId) {
        set({ activePlayerId: null });
      }
    },
  };
});
