import vm from 'vm';
import { Innertube, Platform } from 'youtubei.js';
import { registerStream } from './runtime';
import type { MusicTrack, ResolvedStreamPayload } from './types';

/**
 * YouTube Music through youtubei.js. It runs beside the ProviderSDK wasm, not inside it: its own
 * session, no wasm queue, so a slow wasm search or play never delays it (and vice versa).
 * Streams go through the same token relay as every other provider (googlevideo URLs are locked to
 * the server's IP, so the browser cannot fetch them directly).
 *
 * Known limit: the progressive (itag 140) URLs this resolves serve only the first ~1 MiB, about a
 * minute of audio, because googlevideo gates later ranges. The Swift YouTubeSDK avoids that by
 * using HLS manifests from several clients instead (no PO token). Until that is ported (see
 * docs/providers/gap-table.md) a YouTube track stops after about a minute.
 */

export const YOUTUBE_PROVIDER = 'youtube';

const SEARCH_LIMIT = 12;
const CLIENTS = ['IOS', 'YTMUSIC', 'MWEB'] as const;
// Googlevideo URLs carry their own `expire`; stay a minute inside it.
const URL_SAFETY_MS = 60_000;
const FALLBACK_URL_TTL_MS = 30 * 60_000;
// The relay keeps a token alive while it is being read; this is how long after the last read.
const RELAY_TTL_MS = 3 * 60 * 60_000;

Platform.shim.eval = async (data) => {
  return new vm.Script(`(function() { ${data.output} })()`).runInContext(vm.createContext({}));
};

let sessionPromise: Promise<Innertube> | null = null;

/** One Innertube session per process. Warmed at import so the first search does not pay for it. */
function getSession(): Promise<Innertube> {
  if (!sessionPromise) {
    sessionPromise = Innertube.create({ lang: 'en', location: 'US', generate_session_locally: true }).catch((error) => {
      sessionPromise = null;
      throw error;
    });
  }
  return sessionPromise;
}

getSession().catch(() => {});

type MusicItem = {
  id?: string;
  title?: string;
  artists?: { name?: string }[];
  author?: { name?: string };
  album?: { name?: string };
  duration?: { text?: string; seconds?: number };
  thumbnails?: { url: string; width?: number }[];
};

/** YouTube serves 120 px covers by default; the same URL scales by its size suffix. */
function bigCover(thumbnails: MusicItem['thumbnails']): string | undefined {
  const url = thumbnails?.[thumbnails.length - 1]?.url ?? thumbnails?.[0]?.url;
  return url?.replace(/=w\d+-h\d+/, '=w544-h544');
}

function toTrack(item: MusicItem): MusicTrack | null {
  if (!item.id || !item.title) return null;
  return {
    title: item.title,
    artist: item.artists?.[0]?.name ?? item.author?.name ?? '',
    provider: YOUTUBE_PROVIDER,
    trackId: item.id,
    duration: item.duration?.text ?? '',
    coverArt: bigCover(item.thumbnails),
    albumTitle: item.album?.name,
  };
}

export async function searchYouTube(query: string): Promise<MusicTrack[]> {
  const yt = await getSession();
  const results = await yt.music.search(query, { type: 'song' });
  const items = ((results.songs?.contents ?? []) as unknown as MusicItem[]).slice(0, SEARCH_LIMIT);
  return items.map(toTrack).filter((track): track is MusicTrack => track !== null);
}

type Resolved = { url: string; expiresAt: number };
const resolved = new Map<string, Resolved>();
const inFlight = new Map<string, Promise<Resolved>>();

async function fetchStreamUrl(videoId: string): Promise<Resolved> {
  const yt = await getSession();
  // YouTube answers "login required" per client and per video; the next client often succeeds.
  let format: { url?: string } | undefined;
  let lastError: unknown;
  for (const client of CLIENTS) {
    try {
      format = await yt.getStreamingData(videoId, { type: 'audio', quality: 'best', client });
      if (format?.url) break;
    } catch (error) {
      lastError = error;
    }
  }
  if (!format?.url) throw lastError instanceof Error ? lastError : new Error('YouTube returned no audio format');

  const expire = Number(new URL(format.url).searchParams.get('expire'));
  const expiresAt = Number.isFinite(expire) && expire > 0 ? expire * 1000 - URL_SAFETY_MS : Date.now() + FALLBACK_URL_TTL_MS;
  return { url: format.url, expiresAt };
}

/** Resolved URLs are reused until they expire and concurrent requests for one video share one lookup. */
async function streamUrlFor(videoId: string): Promise<string> {
  const cached = resolved.get(videoId);
  if (cached && cached.expiresAt > Date.now()) return cached.url;

  let pending = inFlight.get(videoId);
  if (!pending) {
    pending = fetchStreamUrl(videoId)
      .then((entry) => {
        resolved.set(videoId, entry);
        return entry;
      })
      .finally(() => inFlight.delete(videoId));
    inFlight.set(videoId, pending);
  }
  return (await pending).url;
}

/** Warm the URL for a track that is likely to play next, so pressing it starts without a lookup. */
export function prefetchYouTubeStream(videoId: string): void {
  streamUrlFor(videoId).catch(() => {});
}

export async function resolveYouTubeStream(
  videoId: string,
  meta: { title: string; artist: string },
): Promise<ResolvedStreamPayload> {
  const url = await streamUrlFor(videoId);
  return {
    url: registerStream(url, RELAY_TTL_MS),
    title: meta.title,
    artist: meta.artist,
    provider: YOUTUBE_PROVIDER,
    trackId: videoId,
  };
}
