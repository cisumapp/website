import vm from 'vm';
import { Innertube, Platform } from 'youtubei.js';
import { registerHlsPlaylist, registerStream } from './runtime';
import type { MusicTrack, ResolvedStreamPayload } from './types';

/**
 * YouTube Music through youtubei.js. It runs beside the ProviderSDK wasm, not inside it: its own
 * session, no wasm queue, so a slow wasm search or play never delays it (and vice versa).
 * Streams go through the same token relay as every other provider (googlevideo URLs are locked to
 * the server's IP, so the browser cannot fetch them directly).
 *
 * Two ways to a stream. HLS is preferred: the iOS client sometimes returns an HLS manifest, whose
 * audio-only rendition has no PO-token gate (this is what the Swift YouTubeSDK plays). When it does
 * not, the progressive itag-140 URL is the fallback, and googlevideo serves only its first ~1 MiB
 * (about a minute of audio) to unauthenticated clients. From the development machine, HLS came back
 * for 1 of 12 music videos, so most tracks still hit that limit; see docs/providers/gap-table.md.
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
  hlsPlaylistFor(videoId).catch(() => {});
}

type HlsEntry = { url: string | null; expiresAt: number };
const hlsCache = new Map<string, HlsEntry>();
const HLS_MISS_TTL_MS = 30 * 60_000;

// Quoted values may contain commas (googlevideo URLs do), so a quote decides where the value ends.
const attr = (line: string, name: string) => {
  const match = line.match(new RegExp(`(?:^|[:,])${name}=(?:"([^"]*)"|([^,]*))`));
  return match?.[1] ?? match?.[2];
};

/** The audio-only media playlist of an HLS master: the AAC-LC rendition when there is one. */
export function pickAudioPlaylist(master: string): string | null {
  const lines = master.split('\n');
  const groupsWithAacLc = new Set<string>();
  for (const line of lines) {
    if (line.startsWith('#EXT-X-STREAM-INF') && line.includes('mp4a.40.2')) {
      const group = attr(line, 'AUDIO');
      if (group) groupsWithAacLc.add(group);
    }
  }

  const audio = lines
    .filter((line) => line.startsWith('#EXT-X-MEDIA') && attr(line, 'TYPE') === 'AUDIO')
    .map((line) => ({ group: attr(line, 'GROUP-ID') ?? '', uri: attr(line, 'URI') }))
    .filter((entry): entry is { group: string; uri: string } => Boolean(entry.uri));

  return (audio.find((entry) => groupsWithAacLc.has(entry.group)) ?? audio[0])?.uri ?? null;
}

async function fetchHlsPlaylist(videoId: string): Promise<string | null> {
  const yt = await getSession();
  const info = await yt.getBasicInfo(videoId, { client: 'IOS' });
  const manifest = info.streaming_data?.hls_manifest_url;
  if (!manifest) return null;

  const response = await fetch(manifest);
  if (!response.ok) return null;
  const playlist = pickAudioPlaylist(await response.text());
  return playlist ? new URL(playlist, manifest).toString() : null;
}

async function hlsPlaylistFor(videoId: string): Promise<string | null> {
  const cached = hlsCache.get(videoId);
  if (cached && cached.expiresAt > Date.now()) return cached.url;

  const url = await fetchHlsPlaylist(videoId).catch(() => null);
  // Playlist URLs expire like stream URLs; "no HLS for this video" is remembered for a while so a retry is cheap.
  hlsCache.set(videoId, { url, expiresAt: Date.now() + (url ? 60 * 60_000 : HLS_MISS_TTL_MS) });
  return url;
}

export async function resolveYouTubeStream(
  videoId: string,
  meta: { title: string; artist: string },
): Promise<ResolvedStreamPayload> {
  // Both lookups run at once: HLS wins when it exists, and the fallback costs no extra time.
  const [hls, progressive] = await Promise.allSettled([hlsPlaylistFor(videoId), streamUrlFor(videoId)]);
  const base = { title: meta.title, artist: meta.artist, provider: YOUTUBE_PROVIDER, trackId: videoId };

  if (hls.status === 'fulfilled' && hls.value) {
    return { ...base, url: registerHlsPlaylist(hls.value, RELAY_TTL_MS), format: 'hls' };
  }
  if (progressive.status === 'fulfilled') {
    return { ...base, url: registerStream(progressive.value, RELAY_TTL_MS) };
  }
  throw progressive.reason;
}
