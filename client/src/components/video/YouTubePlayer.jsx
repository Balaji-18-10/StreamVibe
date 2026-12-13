import React, { useState, useEffect, useRef } from 'react';
import { AlertCircle, ExternalLink, RefreshCw, Loader2 } from 'lucide-react';
import { useAudioStore } from '../../store/audioStore.js';

let isScriptLoading = false;
let isScriptLoaded = false;
const readyCallbacks = [];

const loadYouTubeIFrameAPI = () => {
  return new Promise((resolve) => {
    if (typeof window === 'undefined') return resolve(null);
    if (window.YT && window.YT.Player) {
      isScriptLoaded = true;
      return resolve(window.YT);
    }

    readyCallbacks.push(resolve);

    if (!isScriptLoading) {
      isScriptLoading = true;

      const previousCallback = window.onYouTubeIframeAPIReady;
      window.onYouTubeIframeAPIReady = () => {
        isScriptLoaded = true;
        isScriptLoading = false;
        if (typeof previousCallback === 'function') {
          previousCallback();
        }
        while (readyCallbacks.length > 0) {
          const cb = readyCallbacks.shift();
          cb(window.YT);
        }
      };

      const tag = document.createElement('script');
      tag.id = 'youtube-iframe-api-script';
      tag.src = 'https://www.youtube.com/iframe_api';
      tag.async = true;
      const firstScriptTag = document.getElementsByTagName('script')[0];
      if (firstScriptTag && firstScriptTag.parentNode) {
        firstScriptTag.parentNode.insertBefore(tag, firstScriptTag);
      } else {
        document.head.appendChild(tag);
      }
    }
  });
};

export default function YouTubePlayer({
  videoId,
  title = '',
  thumbnail = '',
  onPlay,
  onEnded,
  className = '',
}) {
  const playerSlotRef = useRef(null);
  const playerRef = useRef(null);
  const currentVideoIdRef = useRef(null);
  const isPlayerReadyRef = useRef(false);
  const hasRecordedViewRef = useRef(false);

  // Stable callback refs to prevent re-triggering player effects on parent state changes
  const onPlayRef = useRef(onPlay);
  onPlayRef.current = onPlay;

  const onEndedRef = useRef(onEnded);
  onEndedRef.current = onEnded;

  const [isBuffering, setIsBuffering] = useState(true);
  const [hasError, setHasError] = useState(false);
  const [errorCode, setErrorCode] = useState(null);
  const [useIframeFallback, setUseIframeFallback] = useState(false);

  const slotIdRef = useRef(`yt-slot-${videoId}-${Math.random().toString(36).substring(2, 7)}`);

  // ─── 1. Audio Synchronization via imperative Store subscription ───
  useEffect(() => {
    const syncAudio = (state) => {
      const player = playerRef.current;
      if (!player || !isPlayerReadyRef.current) return;
      try {
        if (state.isMuted) {
          if (typeof player.mute === 'function') player.mute();
        } else {
          if (typeof player.unMute === 'function') player.unMute();
        }
        if (typeof player.setVolume === 'function') {
          player.setVolume(Math.round(state.volume * 100));
        }
      } catch {}
    };

    // Initial sync
    syncAudio(useAudioStore.getState());

    // Imperative subscription (zero React re-renders)
    const unsubscribe = useAudioStore.subscribe(syncAudio);
    return () => unsubscribe();
  }, []);

  // ─── 2. Coordinate Active Player across StreamVibe ─────────────────
  useEffect(() => {
    const handlePauseOther = (e) => {
      const activeId = e.detail?.activePlayerId;
      if (activeId && activeId !== (videoId || 'youtube_player')) {
        const player = playerRef.current;
        if (player && typeof player.pauseVideo === 'function') {
          try {
            player.pauseVideo();
          } catch {}
        }
      }
    };

    window.addEventListener('streamvibe:pause-other-players', handlePauseOther);
    return () => {
      window.removeEventListener('streamvibe:pause-other-players', handlePauseOther);
    };
  }, [videoId]);

  // ─── 3. Initialize or Update Player ───────────────────────────────
  useEffect(() => {
    if (!videoId) return;

    let isCancelled = false;
    hasRecordedViewRef.current = false;
    setHasError(false);
    setErrorCode(null);
    setIsBuffering(true);

    // If player already exists and is ready, load the new video without rebuilding the iframe
    if (
      playerRef.current &&
      isPlayerReadyRef.current &&
      typeof playerRef.current.loadVideoById === 'function' &&
      currentVideoIdRef.current !== videoId
    ) {
      currentVideoIdRef.current = videoId;
      try {
        playerRef.current.loadVideoById(videoId);
        setIsBuffering(false);
      } catch (err) {
        console.warn('loadVideoById failed, re-creating player:', err);
      }
      return;
    }

    // Set fallback timer in case YouTube API script is blocked by network or adblocker
    const fallbackTimer = setTimeout(() => {
      if (!isCancelled && !playerRef.current && !isScriptLoaded) {
        console.warn('YouTube API timed out; using native responsive iframe fallback.');
        setUseIframeFallback(true);
        setIsBuffering(false);
      }
    }, 4000);

    loadYouTubeIFrameAPI()
      .then((YT) => {
        clearTimeout(fallbackTimer);
        if (isCancelled || !YT) return;

        const slotElement = document.getElementById(slotIdRef.current);
        if (!slotElement) return;

        // Destroy previous instance if any
        if (playerRef.current && typeof playerRef.current.destroy === 'function') {
          try {
            playerRef.current.destroy();
          } catch {}
          playerRef.current = null;
          isPlayerReadyRef.current = false;
        }

        currentVideoIdRef.current = videoId;

        playerRef.current = new YT.Player(slotIdRef.current, {
          videoId,
          width: '100%',
          height: '100%',
          playerVars: {
            autoplay: 1,
            playsinline: 1,
            rel: 0,
            modestbranding: 1,
            enablejsapi: 1,
            origin: typeof window !== 'undefined' ? window.location.origin : '',
            fs: 1,
          },
          events: {
            onReady: (event) => {
              if (isCancelled) return;
              isPlayerReadyRef.current = true;
              setIsBuffering(false);

              const p = event.target;
              if (!p) return;

              // Apply current audio settings from store
              const curState = useAudioStore.getState();
              try {
                if (curState.isMuted && typeof p.mute === 'function') {
                  p.mute();
                } else if (typeof p.unMute === 'function') {
                  p.unMute();
                }
                if (typeof p.setVolume === 'function') {
                  p.setVolume(Math.round(curState.volume * 100));
                }
                // Try playback
                p.playVideo();
              } catch {}
            },
            onStateChange: (event) => {
              if (isCancelled) return;
              const state = event.data;

              // 1: PLAYING
              if (state === 1) {
                setIsBuffering(false);
                useAudioStore.getState().registerActivePlayer(videoId || 'youtube_player');
                if (!hasRecordedViewRef.current) {
                  hasRecordedViewRef.current = true;
                  onPlayRef.current?.();
                }
              } else if (state === 2) {
                // 2: PAUSED
                useAudioStore.getState().unregisterActivePlayer(videoId || 'youtube_player');
              } else if (state === 0) {
                // 0: ENDED
                useAudioStore.getState().unregisterActivePlayer(videoId || 'youtube_player');
                onEndedRef.current?.();
              } else if (state === 3) {
                // 3: BUFFERING
                setIsBuffering(true);
              }
            },
            onError: (event) => {
              if (isCancelled) return;
              console.warn('YouTube Player reported error:', event.data);
              setIsBuffering(false);
              setHasError(true);
              setErrorCode(event.data);
              useAudioStore.getState().unregisterActivePlayer(videoId || 'youtube_player');
            },
          },
        });
      })
      .catch((err) => {
        clearTimeout(fallbackTimer);
        if (!isCancelled) {
          console.warn('YouTube IFrame load error, falling back:', err);
          setUseIframeFallback(true);
          setIsBuffering(false);
        }
      });

    return () => {
      isCancelled = true;
      clearTimeout(fallbackTimer);
    };
  }, [videoId]);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      useAudioStore.getState().unregisterActivePlayer(videoId || 'youtube_player');
      if (playerRef.current && typeof playerRef.current.destroy === 'function') {
        try {
          playerRef.current.destroy();
        } catch {}
        playerRef.current = null;
        isPlayerReadyRef.current = false;
      }
    };
  }, [videoId]);

  const handleRetry = () => {
    setHasError(false);
    setUseIframeFallback(false);
    isPlayerReadyRef.current = false;
    if (playerRef.current && typeof playerRef.current.destroy === 'function') {
      try {
        playerRef.current.destroy();
      } catch {}
      playerRef.current = null;
    }
    // Re-trigger by force reloading slot
    const slot = document.getElementById(slotIdRef.current);
    if (!slot && playerSlotRef.current) {
      playerSlotRef.current.innerHTML = `<div id="${slotIdRef.current}" class="w-full h-full"></div>`;
    }
    currentVideoIdRef.current = null;
    setIsBuffering(true);
    // Reload
    loadYouTubeIFrameAPI().then((YT) => {
      if (!YT) return;
      playerRef.current = new YT.Player(slotIdRef.current, {
        videoId,
        width: '100%',
        height: '100%',
        playerVars: {
          autoplay: 1,
          playsinline: 1,
          rel: 0,
          enablejsapi: 1,
          origin: typeof window !== 'undefined' ? window.location.origin : '',
          fs: 1,
        },
      });
    });
  };

  const getErrorMessage = () => {
    if (errorCode === 101 || errorCode === 150) {
      return 'The content owner has restricted this video from being played in embedded players.';
    }
    if (errorCode === 100) {
      return 'The video requested was not found or has been removed.';
    }
    if (errorCode === 2) {
      return 'The video request contains an invalid parameter.';
    }
    return 'This video is currently unavailable or cannot be embedded.';
  };

  return (
    <div
      className={`relative w-full aspect-video bg-black rounded-2xl overflow-hidden select-none shadow-2xl shadow-black/25 dark:shadow-black/80 border border-sv-border/60 ${className}`}
    >
      {/* ─── Poster & Initial Loading Indicator ─────────────────── */}
      {isBuffering && !hasError && (
        <div className="absolute inset-0 flex flex-col items-center justify-center bg-[#0F0F13] z-10 transition-opacity duration-300">
          {thumbnail && (
            <img
              src={thumbnail}
              alt={title}
              className="absolute inset-0 w-full h-full object-cover opacity-25 filter blur-xs"
            />
          )}
          <div className="relative z-10 flex flex-col items-center gap-3">
            <Loader2 className="w-9 h-9 text-[#FF3038] animate-spin" />
            <p className="text-xs text-zinc-400 font-medium tracking-wide">Connecting to YouTube...</p>
          </div>
        </div>
      )}

      {/* ─── Unavailable / Embedding Restriction State ─────────── */}
      {hasError && (
        <div className="absolute inset-0 flex flex-col items-center justify-center bg-[#111116] p-6 text-center z-20">
          {thumbnail && (
            <img
              src={thumbnail}
              alt={title}
              className="absolute inset-0 w-full h-full object-cover opacity-15 filter blur-md"
            />
          )}
          <div className="relative z-10 flex flex-col items-center max-w-md">
            <div className="w-14 h-14 rounded-2xl bg-[#FF3038]/10 border border-[#FF3038]/20 flex items-center justify-center text-[#FF3038] mb-4 shadow-lg shadow-[#FF3038]/10">
              <AlertCircle className="w-7 h-7" />
            </div>
            <h3 className="text-base sm:text-lg font-bold text-white mb-2">
              Embedding Restricted by YouTube
            </h3>
            <p className="text-xs sm:text-sm text-zinc-400 leading-relaxed mb-6">
              {getErrorMessage()}
            </p>

            <div className="flex flex-wrap items-center justify-center gap-3">
              <a
                href={`https://www.youtube.com/watch?v=${videoId}`}
                target="_blank"
                rel="noopener noreferrer"
                className="flex items-center gap-2 px-5 py-2.5 rounded-xl text-xs font-semibold bg-[#FF3038] hover:bg-[#E0222A] text-white shadow-lg shadow-[#FF3038]/25 transition-all hover:scale-105 active:scale-95 cursor-pointer"
              >
                <span>Watch on YouTube</span>
                <ExternalLink className="w-4 h-4" />
              </a>

              <button
                type="button"
                onClick={handleRetry}
                className="flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs font-semibold bg-white/10 hover:bg-white/15 text-white border border-white/10 transition-colors cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>Retry</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ─── Native Fallback Iframe (if YouTube API is blocked) ─── */}
      {useIframeFallback && !hasError ? (
        <iframe
          src={`https://www.youtube-nocookie.com/embed/${videoId}?autoplay=1&playsinline=1&rel=0&enablejsapi=1&origin=${encodeURIComponent(
            typeof window !== 'undefined' ? window.location.origin : ''
          )}`}
          title={title || 'YouTube Video Player'}
          allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
          allowFullScreen
          className="w-full h-full border-0"
        />
      ) : (
        /* ─── Target Container Slot for YouTube IFrame API ────── */
        <div ref={playerSlotRef} className="w-full h-full">
          <div id={slotIdRef.current} className="w-full h-full" />
        </div>
      )}
    </div>
  );
}
