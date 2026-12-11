'use client';

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import posthog from 'posthog-js';
import { parseDuration, resolvePlayback, trackKey } from '@/lib/music/client';
import { loadSource } from '@/lib/music/hls-client';
import { addListenedSeconds, recordPlayStart } from '@/lib/music/history';
import type { MusicTrack } from '@/lib/music/types';

export type PlayStatus = 'idle' | 'loading' | 'playing' | 'paused' | 'error';

type PlayerState = {
  track: MusicTrack | null;
  queue: MusicTrack[];
  status: PlayStatus;
  error: string | null;
};

type PlayerApi = PlayerState & {
  isPlaying: boolean;
  play: (track: MusicTrack, queue?: MusicTrack[]) => void;
  toggle: () => void;
  next: () => void;
  previous: () => void;
  seek: (seconds: number) => void;
};

/** Playback position lives outside React state: it ticks several times a second and only the
 *  scrubber and clock need it, so the rest of the tree must not re-render with it. */
type Clock = { current: number; duration: number };
let clock: Clock = { current: 0, duration: 0 };
const clockListeners = new Set<() => void>();
const setClock = (next: Clock) => {
  clock = next;
  clockListeners.forEach((notify) => notify());
};
const subscribeClock = (notify: () => void) => {
  clockListeners.add(notify);
  return () => void clockListeners.delete(notify);
};
const SERVER_CLOCK: Clock = { current: 0, duration: 0 };
export const usePlaybackClock = () => useSyncExternalStore(subscribeClock, () => clock, () => SERVER_CLOCK);

const PlayerContext = createContext<PlayerApi | null>(null);

export function usePlayer(): PlayerApi {
  const value = useContext(PlayerContext);
  if (!value) throw new Error('usePlayer must be used inside <PlayerProvider>');
  return value;
}

export function PlayerProvider({ children }: { children: React.ReactNode }) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const resolveAbort = useRef<AbortController | null>(null);
  const listened = useRef({ key: '', last: 0, pending: 0 });
  const [state, setState] = useState<PlayerState>({ track: null, queue: [], status: 'idle', error: null });
  const stateRef = useRef(state);
  useEffect(() => {
    stateRef.current = state;
  });

  const flushListened = useCallback(() => {
    const { key, pending } = listened.current;
    if (key && pending >= 1) {
      addListenedSeconds(key, Math.round(pending));
      listened.current.pending = 0;
    }
  }, []);

  const play = useCallback(
    (track: MusicTrack, queue?: MusicTrack[]) => {
      const audio = audioRef.current;
      if (!audio) return;

      flushListened();
      resolveAbort.current?.abort();
      const controller = new AbortController();
      resolveAbort.current = controller;
      audio.pause();

      const nextQueue = queue ?? stateRef.current.queue;
      setState({ track, queue: nextQueue.length ? nextQueue : [track], status: 'loading', error: null });
      setClock({ current: 0, duration: parseDuration(track.duration) });

      resolvePlayback(track, controller.signal)
        .then((payload) => {
          if (controller.signal.aborted) return;
          // The provider's resolved metadata can be fuller than the search row's.
          const resolved: MusicTrack = {
            ...track,
            coverArt: payload.coverArt ?? track.coverArt,
            artistImage: payload.artistImage ?? track.artistImage,
            albumTitle: payload.albumTitle ?? track.albumTitle,
          };
          setState((s) => ({ ...s, track: resolved }));
          recordPlayStart(resolved);
          listened.current = { key: trackKey(resolved), last: 0, pending: 0 };
          posthog.capture('track_played', { title: track.title, artist: track.artist, provider: track.provider });
          return loadSource(audio, payload.url, payload.format, controller.signal)
            .then(() => (controller.signal.aborted ? undefined : audio.play()))
            .catch((error: unknown) => {
              // Autoplay refused (no user gesture left after the network round trip): wait for a tap.
              if (controller.signal.aborted) return;
              console.warn('Playback needs a tap:', error);
              setState((s) => ({ ...s, status: 'paused' }));
            });
        })
        .catch((error: unknown) => {
          if (controller.signal.aborted) return;
          console.error('Playback failed:', error);
          setState((s) => ({ ...s, status: 'error', error: 'This track could not be played. Try another source.' }));
        });
    },
    [flushListened],
  );

  const step = useCallback(
    (direction: 1 | -1) => {
      const { track, queue } = stateRef.current;
      if (!track || queue.length === 0) return;
      const index = queue.findIndex((t) => trackKey(t) === trackKey(track));
      const target = queue[index + direction];
      if (target) play(target);
    },
    [play],
  );

  const toggle = useCallback(() => {
    const audio = audioRef.current;
    if (!audio || !stateRef.current.track) return;
    if (audio.paused) void audio.play().catch(() => {});
    else audio.pause();
  }, []);

  const seek = useCallback((seconds: number) => {
    const audio = audioRef.current;
    if (!audio || !Number.isFinite(seconds)) return;
    audio.currentTime = Math.max(0, seconds);
    setClock({ ...clock, current: audio.currentTime });
  }, []);

  // Audio element events -> state and the clock.
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;

    const onTime = () => {
      const current = audio.currentTime;
      const delta = current - listened.current.last;
      if (delta > 0 && delta < 1.5) listened.current.pending += delta;
      listened.current.last = current;
      if (listened.current.pending >= 10) flushListened();
      setClock({ current, duration: Number.isFinite(audio.duration) ? audio.duration : clock.duration });
    };
    const onPlaying = () => setState((s) => (s.track ? { ...s, status: 'playing', error: null } : s));
    const onPause = () => {
      flushListened();
      setState((s) => (s.status === 'playing' ? { ...s, status: 'paused' } : s));
    };
    const onWaiting = () => setState((s) => (s.status === 'playing' ? { ...s, status: 'loading' } : s));
    const onEnded = () => {
      flushListened();
      step(1);
      // Last track: leave the clock at the end and show paused.
      setState((s) => (s.status === 'playing' ? { ...s, status: 'paused' } : s));
    };
    const onError = () => {
      if (!audio.src || !stateRef.current.track) return;
      setState((s) => ({ ...s, status: 'error', error: 'The stream stopped. Try again or pick another track.' }));
    };

    audio.addEventListener('timeupdate', onTime);
    audio.addEventListener('loadedmetadata', onTime);
    audio.addEventListener('playing', onPlaying);
    audio.addEventListener('pause', onPause);
    audio.addEventListener('waiting', onWaiting);
    audio.addEventListener('ended', onEnded);
    audio.addEventListener('error', onError);
    window.addEventListener('pagehide', flushListened);
    return () => {
      audio.removeEventListener('timeupdate', onTime);
      audio.removeEventListener('loadedmetadata', onTime);
      audio.removeEventListener('playing', onPlaying);
      audio.removeEventListener('pause', onPause);
      audio.removeEventListener('waiting', onWaiting);
      audio.removeEventListener('ended', onEnded);
      audio.removeEventListener('error', onError);
      window.removeEventListener('pagehide', flushListened);
    };
  }, [flushListened, step]);

  // Lock screen / media key controls.
  useEffect(() => {
    if (!('mediaSession' in navigator)) return;
    const { track } = state;
    if (!track) return;
    navigator.mediaSession.metadata = new MediaMetadata({
      title: track.title,
      artist: track.artist,
      album: track.albumTitle ?? '',
      artwork: track.coverArt ? [{ src: track.coverArt }] : [],
    });
    navigator.mediaSession.setActionHandler('play', toggle);
    navigator.mediaSession.setActionHandler('pause', toggle);
    navigator.mediaSession.setActionHandler('nexttrack', () => step(1));
    navigator.mediaSession.setActionHandler('previoustrack', () => step(-1));
  }, [state, toggle, step]);

  const api = useMemo<PlayerApi>(
    () => ({ ...state, isPlaying: state.status === 'playing', play, toggle, next: () => step(1), previous: () => (clock.current > 3 ? seek(0) : step(-1)), seek }),
    [state, play, toggle, step, seek],
  );

  return (
    <PlayerContext.Provider value={api}>
      {children}
      <audio ref={audioRef} preload="auto" />
    </PlayerContext.Provider>
  );
}
