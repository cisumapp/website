'use client';

import { useSyncExternalStore } from 'react';
import { trackKey } from './client';
import type { MusicTrack } from './types';

/**
 * Listening history for this browser only (localStorage). One entry per track, newest play wins.
 * Feeds "Jump Back In" and the Rechords recap; it knows nothing about plays elsewhere.
 */
export type HistoryEntry = {
  key: string;
  title: string;
  artist: string;
  provider: string;
  trackId: string;
  duration: string;
  coverArt?: string;
  artistImage?: string;
  albumTitle?: string;
  startedAt: number;
  plays: number;
  listenedSeconds: number;
};

const STORAGE_KEY = 'cisum.history.v1';
const MAX_ENTRIES = 300;
const EMPTY: HistoryEntry[] = [];

let cache: HistoryEntry[] | null = null;
const listeners = new Set<() => void>();

function read(): HistoryEntry[] {
  if (cache) return cache;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    const parsed = raw ? (JSON.parse(raw) as HistoryEntry[]) : [];
    cache = Array.isArray(parsed) ? parsed : [];
  } catch {
    cache = [];
  }
  return cache;
}

function write(entries: HistoryEntry[]) {
  cache = entries;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(entries));
  } catch {
    // Storage full or blocked: keep the in-memory copy for this session.
  }
  listeners.forEach((notify) => notify());
}

function subscribe(notify: () => void) {
  listeners.add(notify);
  const onStorage = (event: StorageEvent) => {
    if (event.key === STORAGE_KEY) {
      cache = null;
      notify();
    }
  };
  window.addEventListener('storage', onStorage);
  return () => {
    listeners.delete(notify);
    window.removeEventListener('storage', onStorage);
  };
}

/** Newest first. Server render and first client render both see an empty list. */
export function useHistory(): HistoryEntry[] {
  return useSyncExternalStore(subscribe, read, () => EMPTY);
}

export function recordPlayStart(track: MusicTrack) {
  const key = trackKey(track);
  const previous = read().find((entry) => entry.key === key);
  const entry: HistoryEntry = {
    key,
    title: track.title,
    artist: track.artist,
    provider: track.provider.toUpperCase(),
    trackId: track.trackId,
    duration: track.duration,
    coverArt: track.coverArt,
    artistImage: track.artistImage,
    albumTitle: track.albumTitle,
    startedAt: Date.now(),
    plays: (previous?.plays ?? 0) + 1,
    listenedSeconds: previous?.listenedSeconds ?? 0,
  };
  write([entry, ...read().filter((e) => e.key !== key)].slice(0, MAX_ENTRIES));
}

export function addListenedSeconds(key: string, seconds: number) {
  if (seconds <= 0) return;
  const entries = read();
  if (!entries.some((entry) => entry.key === key)) return;
  write(entries.map((entry) => (entry.key === key ? { ...entry, listenedSeconds: entry.listenedSeconds + seconds } : entry)));
}
