import { randomUUID } from 'node:crypto';
import { defaultNodeSetup } from '@/wasm/platforms/node.js';
import { instantiate } from '@/wasm/instantiate.js';
import type { MusicTrack, ResolvedStreamPayload } from './types';

const RUNTIME_READY_TIMEOUT_MS = 30_000;
const PLAY_TIMEOUT_MS = 60_000;
// Partial results already reached the client; a slow provider must not hold the spinner forever.
const SEARCH_SOFT_DEADLINE_MS = 20_000;
const STREAM_TTL_MS = 10 * 60 * 1000;

export type StreamEntry = {
  url: string;
  expiresAt: number;
  ttlMs: number;
  /** HLS only: upstream URLs of the playlist's segments, in the order the rewritten playlist numbers them. */
  segments?: string[];
  /** HLS only: the rewritten playlist, so a second fetch (seek, retry, native probe) costs nothing. */
  playlist?: Promise<string>;
};

type PendingPlay = {
  resolve: (payload: ResolvedStreamPayload) => void;
  reject: (error: unknown) => void;
  provider: string;
  trackId: string;
  timer: ReturnType<typeof setTimeout>;
};

type PendingSearch = {
  requestId: string;
  timer: ReturnType<typeof setTimeout>;
  onPartial: (tracks: MusicTrack[]) => void;
  onComplete: () => void;
};

/**
 * Functions the Swift wasm module installs on globalThis (performWasmSearch, playWasmTrack)
 * and the callbacks it calls back into. Callbacks tolerate an older wasm build that omits
 * the trailing requestId / provider / trackId arguments.
 */
type GlobalState = {
  wasmTrackCacheMerges?: boolean;
  performWasmSearch?: (query: string, requestId: string) => void;
  playWasmTrack?: (provider: string, trackId: string) => void;
  updateSearchResults?: (tracks: unknown, requestId?: string) => void;
  onPartialSearchResults?: (tracks: unknown, requestId?: string) => void;
  onPlayError?: (provider: string, trackId: string, message: string) => void;
  playAudio?: (
    url: string,
    title: string,
    artist: string,
    cover?: string,
    artistImage?: string,
    albumTitle?: string,
    provider?: string,
    trackId?: string,
  ) => void;
};

/**
 * The shipped wasm keeps only the tracks of its last completed search and can play nothing else
 * (see docs/providers/gap-table.md). `cacheKeys` mirrors that, so a play for a track outside it
 * can re-run a search first. A wasm built with the registry patch merges its cache and says so.
 */
let cacheKeys = new Set<string>();
/** Tracks seen in partial callbacks of the search now running: the shipped wasm sends its final callback empty. */
let searchKeys = new Set<string>();
const keyOf = (provider: string, trackId: string) => `${provider.toLowerCase()}:${trackId}`;
const mergesTrackCache = () => (globalThis as unknown as { wasmTrackCacheMerges?: boolean }).wasmTrackCacheMerges === true;

let runtimePromise: Promise<void> | null = null;
let requestQueue: Promise<void> = Promise.resolve();
let pendingSearch: PendingSearch | null = null;
let pendingPlay: PendingPlay | null = null;
// On globalThis so every route bundle (and dev hot reloads) shares one token table.
const streamStore: Map<string, StreamEntry> = ((globalThis as { __cisumStreams?: Map<string, StreamEntry> }).__cisumStreams ??= new Map());

function getGlobalState(): GlobalState {
  return globalThis as unknown as GlobalState;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function normalizeTrack(track: any): MusicTrack {
  const text = (value: unknown) => (typeof value === 'string' && value.length > 0 ? value : undefined);
  return {
    title: typeof track?.title === 'string' ? track.title : '',
    artist: typeof track?.artist === 'string' ? track.artist : '',
    provider: typeof track?.provider === 'string' ? track.provider : 'UNKNOWN',
    trackId: typeof track?.trackId === 'string' ? track.trackId : '',
    duration: typeof track?.duration === 'string' ? track.duration : '',
    coverArt: text(track?.coverArt),
    artistImage: text(track?.artistImage),
    albumTitle: text(track?.albumTitle),
  };
}

function normalizeTracks(tracks: unknown): MusicTrack[] {
  return Array.isArray(tracks) ? tracks.map(normalizeTrack) : [];
}

function cleanupExpiredStreams() {
  const now = Date.now();

  for (const [token, entry] of streamStore.entries()) {
    if (entry.expiresAt <= now) {
      streamStore.delete(token);
    }
  }
}

function enqueue<T>(task: () => Promise<T>): Promise<T> {
  const next = requestQueue.then(task, task);
  requestQueue = next.then(() => undefined, () => undefined);
  return next;
}

function waitForGlobalFunction(name: keyof GlobalState, timeoutMs = RUNTIME_READY_TIMEOUT_MS) {
  return new Promise<void>((resolve, reject) => {
    const start = Date.now();

    const poll = () => {
      if (typeof getGlobalState()[name] === 'function') {
        resolve();
        return;
      }

      if (Date.now() - start >= timeoutMs) {
        reject(new Error(`Timed out waiting for ${String(name)} to initialize`));
        return;
      }

      setTimeout(poll, 25);
    };

    poll();
  });
}

/** A callback belongs to the live search unless it names a different request. */
function searchOwns(requestId?: string) {
  return pendingSearch !== null && (requestId === undefined || requestId === '' || requestId === pendingSearch.requestId);
}

function installCallbacks() {
  const globalState = getGlobalState();

  globalState.updateSearchResults = (tracks: unknown, requestId?: string) => {
    // Every completed search replaces the wasm's cache, abandoned ones included.
    const finalKeys = normalizeTracks(tracks).map((t) => keyOf(t.provider, t.trackId));
    cacheKeys = finalKeys.length > 0 ? new Set(finalKeys) : new Set(searchKeys);
    if (pendingSearch && searchOwns(requestId)) {
      pendingSearch.onComplete();
    }
  };

  globalState.onPartialSearchResults = (tracks: unknown, requestId?: string) => {
    if (pendingSearch && searchOwns(requestId)) {
      const batch = normalizeTracks(tracks);
      batch.forEach((t) => searchKeys.add(keyOf(t.provider, t.trackId)));
      pendingSearch.onPartial(batch);
    }
  };

  globalState.onPlayError = (provider: string, trackId: string, message: string) => {
    if (pendingPlay && pendingPlay.provider === provider.toLowerCase() && pendingPlay.trackId === trackId) {
      pendingPlay.reject(new Error(message));
    }
  };

  globalState.playAudio = (
    url: string,
    title: string,
    artist: string,
    cover?: string,
    artistImage?: string,
    albumTitle?: string,
    provider?: string,
    trackId?: string,
  ) => {
    if (!pendingPlay) {
      return;
    }

    // A result for a request that already timed out must not resolve the next one.
    if (provider !== undefined && (provider !== pendingPlay.provider || trackId !== pendingPlay.trackId)) {
      return;
    }

    const current = pendingPlay;
    const relayUrl = registerStream(url);

    current.resolve({
      url: relayUrl,
      title,
      artist,
      provider: current.provider,
      trackId: current.trackId,
      coverArt: cover && cover.length > 0 ? cover : undefined,
      artistImage: artistImage && artistImage.length > 0 ? artistImage : undefined,
      albumTitle: albumTitle && albumTitle.length > 0 ? albumTitle : undefined,
    });
  };
}

async function ensureRuntime() {
  if (!runtimePromise) {
    runtimePromise = (async () => {
      installCallbacks();
      const setup = await defaultNodeSetup({
        onExit: (code: number) => {
          throw new Error(`ProviderSDK WASM exited with code ${code}`);
        },
      });

      await instantiate(setup);
      await waitForGlobalFunction('performWasmSearch');
      await waitForGlobalFunction('playWasmTrack');
    })().catch((error) => {
      runtimePromise = null;
      throw error;
    });
  }

  await runtimePromise;
}

/** Hands the browser a same-origin URL for an upstream stream; the stream route relays it with Range support. */
export function registerStream(url: string, ttlMs: number = STREAM_TTL_MS): string {
  const token = randomUUID();
  streamStore.set(token, { url, ttlMs, expiresAt: Date.now() + ttlMs });
  cleanupExpiredStreams();
  return `/api/music/stream/${token}`;
}

/** The entry for a token, kept alive by this read (each Range request while a song plays or is paused). */
export function getStreamEntry(token: string): StreamEntry | null {
  cleanupExpiredStreams();
  const entry = streamStore.get(token);
  if (!entry) return null;
  entry.expiresAt = Date.now() + entry.ttlMs;
  return entry;
}

export function getStreamUrl(token: string): string | null {
  return getStreamEntry(token)?.url ?? null;
}

/**
 * An HLS media playlist: the browser gets `/api/music/hls/<token>`, a playlist whose segments point
 * back at this server. The playlist is fetched and rewritten right away, so it is ready (or in
 * flight) by the time the browser asks for it.
 */
export function registerHlsPlaylist(url: string, ttlMs: number = STREAM_TTL_MS): string {
  const token = randomUUID();
  const entry: StreamEntry = { url, ttlMs, expiresAt: Date.now() + ttlMs, segments: [] };
  streamStore.set(token, entry);
  cleanupExpiredStreams();
  hlsPlaylistBody(token, entry).catch(() => {});
  return `/api/music/hls/${token}`;
}

/** The playlist with every segment (and init map) pointed at `/api/music/hls/<token>/<index>`. Fetched once per token. */
export function hlsPlaylistBody(token: string, entry: StreamEntry): Promise<string> {
  entry.playlist ??= (async () => {
    const upstream = await fetch(entry.url, { headers: { Accept: '*/*' } });
    if (!upstream.ok) throw new Error(`HLS playlist upstream ${upstream.status}`);

    const segments: string[] = [];
    const rewrite = (uri: string) => {
      segments.push(new URL(uri, entry.url).toString());
      return `/api/music/hls/${token}/${segments.length - 1}`;
    };

    const body = (await upstream.text())
      .split('\n')
      .map((line) => {
        const trimmed = line.trim();
        if (!trimmed) return line;
        if (!trimmed.startsWith('#')) return rewrite(trimmed);
        // EXT-X-MAP / EXT-X-KEY carry a URI="..." attribute.
        return line.replace(/URI="([^"]+)"/, (_m, uri: string) => `URI="${rewrite(uri)}"`);
      })
      .join('\n');

    entry.segments = segments;
    return body;
  })();
  // A failed fetch is not kept: the next request tries again.
  entry.playlist.catch(() => {
    entry.playlist = undefined;
  });
  return entry.playlist;
}

export async function warmRuntime() {
  await ensureRuntime();
}

function runSearch(query: string, onPartial: (tracks: MusicTrack[]) => void, signal?: AbortSignal): Promise<void> {
  // Abandoned while queued (the client navigated away): don't spend the wasm runtime on it.
  if (signal?.aborted) {
    return Promise.resolve();
  }

  return new Promise<void>((resolve, reject) => {
    const requestId = randomUUID();
    let settled = false;

    const finish = () => {
      if (settled) {
        return;
      }

      settled = true;
      clearTimeout(timer);
      // Finishing at the deadline or on abort never saw the final callback; what answered so far is the best guess.
      if (searchKeys.size > 0) {
        cacheKeys = new Set(searchKeys);
      }
      signal?.removeEventListener('abort', finish);
      if (pendingSearch?.requestId === requestId) {
        pendingSearch = null;
      }
      resolve();
    };

    const timer = setTimeout(finish, SEARCH_SOFT_DEADLINE_MS);
    // An abort frees the queue for the next search; the wasm side finishes on its own and its
    // late callbacks are dropped by request id.
    signal?.addEventListener('abort', finish, { once: true });

    searchKeys = new Set();
    pendingSearch = { requestId, timer, onPartial, onComplete: finish };

    try {
      const globalState = getGlobalState();
      if (typeof globalState.performWasmSearch !== 'function') {
        throw new Error('performWasmSearch is not available');
      }

      globalState.performWasmSearch(query, requestId);
    } catch (error) {
      settled = true;
      clearTimeout(timer);
      pendingSearch = null;
      reject(error);
    }
  });
}

/**
 * Federated search across every provider the wasm module registers. `onPartial` fires once per
 * provider that answers; the promise settles when all have, or at the soft deadline.
 * Searches are serialized: the wasm module has one global callback slot.
 */
export async function searchTracksStream(
  query: string,
  onPartial: (tracks: MusicTrack[]) => void,
  signal?: AbortSignal,
): Promise<void> {
  return enqueue(async () => {
    if (signal?.aborted) {
      return;
    }

    await ensureRuntime();
    await runSearch(query, onPartial, signal);
  });
}

/**
 * `hint` is a search string that should surface the track again ("artist title"). It is used only
 * when the wasm no longer holds the track (history items, an earlier shelf).
 */
export async function resolveStream(
  provider: string,
  trackId: string,
  hint?: string,
  match?: { title: string; artist: string },
): Promise<ResolvedStreamPayload> {
  return enqueue(async () => {
    await ensureRuntime();

    if (!mergesTrackCache() && hint && !cacheKeys.has(keyOf(provider, trackId))) {
      // The hint search can return different ids than the original one, so pick the same song
      // (same provider, title, artist) out of what it returned.
      const norm = (s: string) => s.trim().toLowerCase();
      const found: MusicTrack[] = [];
      await runSearch(hint, (tracks) => found.push(...tracks));
      const same = found.find(
        (t) =>
          t.provider.toLowerCase() === provider.toLowerCase() &&
          (t.trackId === trackId || (match && norm(t.title) === norm(match.title) && norm(t.artist) === norm(match.artist))),
      );
      if (!same || !cacheKeys.has(keyOf(same.provider, same.trackId))) {
        throw new Error('Track is no longer available from its source; search for it again');
      }
      trackId = same.trackId;
    }

    return await new Promise<ResolvedStreamPayload>((resolve, reject) => {
      const normalizedProvider = provider.toLowerCase();
      let settled = false;

      const settle = (callback: () => void) => {
        if (settled) {
          return;
        }

        settled = true;
        clearTimeout(timer);
        if (pendingPlay === pending) {
          pendingPlay = null;
        }
        callback();
      };

      const timer = setTimeout(() => {
        settle(() => {
          // The shipped wasm never reports a failed play and can stay wedged afterwards, so the next
          // request boots a fresh instance (a rebuilt wasm reports failures via onPlayError instead).
          if (!mergesTrackCache()) {
            runtimePromise = null;
            cacheKeys = new Set();
          }
          reject(new Error(`Stream resolution timed out after ${PLAY_TIMEOUT_MS}ms`));
        });
      }, PLAY_TIMEOUT_MS);

      const pending: PendingPlay = {
        timer,
        provider: normalizedProvider,
        trackId,
        resolve: (payload) => settle(() => resolve(payload)),
        reject: (error) => settle(() => reject(error)),
      };
      pendingPlay = pending;

      try {
        const globalState = getGlobalState();
        if (typeof globalState.playWasmTrack !== 'function') {
          throw new Error('playWasmTrack is not available');
        }

        globalState.playWasmTrack(normalizedProvider, trackId);
      } catch (error) {
        settle(() => reject(error));
      }
    });
  });
}
