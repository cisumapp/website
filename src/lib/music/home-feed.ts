'use client';

import { useCallback, useEffect, useState } from 'react';
import { searchStream } from './client';
import type { MusicTrack } from './types';

/**
 * Home shelves. The wasm bridge exposes federated search only; there is no chart endpoint
 * (see docs/providers/gap-table.md), so Top Songs and Trending are seed searches. Swap these
 * for a chart source later without touching the screens.
 */
export const HOME_SEEDS = {
  topSongs: 'Michael Jackson',
  trending: 'Linkin Park',
} as const;

const SHELF_SIZE = 12;
const CACHE_MS = 15 * 60 * 1000;

const norm = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/** One row per song across providers, keeping the copy that has artwork. */
export function dedupeTracks(tracks: MusicTrack[]): MusicTrack[] {
  const seen = new Map<string, MusicTrack>();
  for (const track of tracks) {
    const key = `${norm(track.title)}|${norm(track.artist)}`;
    const existing = seen.get(key);
    if (!existing || (!existing.coverArt && track.coverArt)) seen.set(key, track);
  }
  return [...seen.values()];
}

export type ShelfState = { status: 'loading' | 'ready' | 'error'; tracks: MusicTrack[] };

function readCache(query: string): MusicTrack[] | null {
  try {
    const raw = sessionStorage.getItem(`cisum.shelf.${query}`);
    if (!raw) return null;
    const { at, tracks } = JSON.parse(raw) as { at: number; tracks: MusicTrack[] };
    return Date.now() - at < CACHE_MS ? tracks : null;
  } catch {
    return null;
  }
}

/** Loads one shelf. Starts only when `enabled`, so shelves can load one after another. */
export function useShelf(query: string, enabled: boolean): ShelfState & { reload: () => void } {
  const [attempt, setAttempt] = useState(0);
  const key = `${query}#${attempt}`;
  const [done, setDone] = useState<{ key: string; status: 'ready' | 'error'; tracks: MusicTrack[] } | null>(null);

  useEffect(() => {
    if (!enabled) return;

    const controller = new AbortController();
    const cached = attempt === 0 ? readCache(query) : null;

    const load = cached
      ? Promise.resolve(cached)
      : (async () => {
          let collected: MusicTrack[] = [];
          await searchStream(query, (batch) => (collected = collected.concat(batch)), controller.signal);
          const tracks = dedupeTracks(collected).slice(0, SHELF_SIZE);
          if (tracks.length === 0) throw new Error('No results');
          try {
            sessionStorage.setItem(`cisum.shelf.${query}`, JSON.stringify({ at: Date.now(), tracks }));
          } catch {}
          return tracks;
        })();

    load
      .then((tracks) => setDone({ key, status: 'ready', tracks }))
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        console.error('Shelf failed:', query, error);
        setDone({ key, status: 'error', tracks: [] });
      });

    return () => controller.abort();
  }, [query, enabled, attempt, key]);

  const reload = useCallback(() => setAttempt((n) => n + 1), []);
  const state: ShelfState = done?.key === key ? done : { status: 'loading', tracks: [] };
  return { ...state, reload };
}
