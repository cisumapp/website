import { randomUUID } from 'node:crypto';
import { defaultNodeSetup } from '@/wasm/platforms/node.js';
import { instantiate } from '@/wasm/instantiate.js';
import { registerStream } from './tokens';
import type { MusicTrack, ResolvedStreamPayload } from './types';

const RUNTIME_READY_TIMEOUT_MS = 30_000;
const PLAY_TIMEOUT_MS = 60_000;
// A wasm provider that resolves at all answers in a few seconds; past this it is treated as dead.
const FALLBACK_TRY_MS = 12_000;
// Partial results already reached the client; a slow provider must not hold the spinner forever.
const SEARCH_SOFT_DEADLINE_MS = 20_000;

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
  /** Absolute time (ms) the caller must answer by; the play gives up before it instead of being killed. */
  deadline?: number,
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

    return await playResolved(provider, trackId, timeLeft(deadline));
  });
}

/** Plays a track the wasm cache already holds. Caller is on the queue and has ensured the runtime. */
// Time left before `deadline`, capped at the normal play timeout; at least 1 s so a late call still fails cleanly.
const timeLeft = (deadline?: number) => (deadline ? Math.max(1_000, Math.min(PLAY_TIMEOUT_MS, deadline - Date.now())) : PLAY_TIMEOUT_MS);

function playResolved(provider: string, trackId: string, timeoutMs: number = PLAY_TIMEOUT_MS): Promise<ResolvedStreamPayload> {
  return new Promise<ResolvedStreamPayload>((resolve, reject) => {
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
        reject(new Error(`Stream resolution timed out after ${timeoutMs}ms`));
      });
    }, timeoutMs);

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
}

const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/\((feat|ft|with)[^)]*\)|\[[^\]]*\]|-\s*(remaster|remastered|radio edit|single version).*/gi, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

/**
 * Last resort for a track whose own source can't stream it (e.g. YouTube is bot-gated on this host):
 * search the wasm providers for the same song and play whichever match streams. Tries matches in
 * `preferred` provider order, then by how many play, so a dead match doesn't sink the request.
 */
export async function resolveStreamByMatch(
  query: string,
  match: { title: string; artist: string },
  preferred: string[] = [],
  deadline?: number,
): Promise<ResolvedStreamPayload> {
  return enqueue(async () => {
    await ensureRuntime();

    const found: MusicTrack[] = [];
    await runSearch(query, (tracks) => found.push(...tracks));

    const wantTitle = norm(match.title);
    const wantArtist = norm(match.artist);
    const artistTokens = new Set(wantArtist.split(' ').filter(Boolean));
    const candidates = found
      .filter((t) => cacheKeys.has(keyOf(t.provider, t.trackId)))
      .map((t) => {
        const title = norm(t.title);
        const artist = norm(t.artist);
        const titleHit = title === wantTitle || title.includes(wantTitle) || wantTitle.includes(title);
        const artistHit = !wantArtist || artist.split(' ').some((tok) => artistTokens.has(tok));
        const rank = preferred.indexOf(t.provider.toLowerCase());
        return { track: t, score: (titleHit ? 2 : 0) + (artistHit ? 1 : 0), rank: rank < 0 ? preferred.length : rank };
      })
      // Need at least the title to line up; an artist-only hit is a different song.
      .filter((c) => c.score >= 2)
      .sort((a, b) => b.score - a.score || a.rank - b.rank);

    // One try per provider: when a provider can't stream from this host, its other matches can't either.
    const perProvider = candidates.filter((c, i) => candidates.findIndex((o) => o.track.provider === c.track.provider) === i);

    let lastError: unknown = new Error('No alternate source had this track');
    for (const { track } of perProvider) {
      // Out of time: answer with the last error instead of starting a play the function can't finish.
      if (deadline && deadline - Date.now() < 3_000) break;
      try {
        // The shipped wasm logs a failed resolve but never reports it, so a dead provider only shows
        // up as a timeout. Cap each try so the next provider still gets a turn inside the budget.
        const payload = await playResolved(track.provider, track.trackId, Math.min(FALLBACK_TRY_MS, timeLeft(deadline)));
        return { ...payload, title: match.title, artist: match.artist };
      } catch (error) {
        lastError = error;
        // A timeout resets the wasm runtime (and its track cache); boot it again and repeat the search
        // so the next provider's track is playable.
        if (runtimePromise === null && (!deadline || deadline - Date.now() > 10_000)) {
          await ensureRuntime();
          await runSearch(query, () => {});
        }
      }
    }
    throw lastError;
  });
}
