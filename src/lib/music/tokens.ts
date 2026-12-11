import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { gunzipSync, gzipSync } from 'node:zlib';

/**
 * Relay tokens that survive across serverless instances.
 *
 * A play request and the audio/segment requests that follow it can land on different Vercel
 * instances, so a token cannot mean "look this up in memory". Instead the upstream URL is sealed
 * into the token itself: `base64url(iv | tag | AES-256-GCM(gzip(json)))`, with an expiry. Any instance
 * can open a token with the shared STREAM_SIGNING_KEY and fetch the upstream URL; no shared store.
 *
 * Encrypted, not just signed: the upstream URL carries the WebPO token (`pot=`) and this server's IP
 * (googlevideo's `ip/` parameter), and a signed-only token would hand both to anyone with devtools.
 * GCM's tag also authenticates the token, so a tampered or foreign one fails to open.
 *
 * The key lives in the environment. Without one, a per-process random key is used, which keeps
 * same-instance behavior and degrades gracefully (only cross-instance lookups fail).
 */

// Signed tokens cannot be extended on read like the old in-memory ones could, so default long
// enough for a paused player to resume; an upstream `expire` shortens it when there is one.
const STREAM_TTL_MS = 2 * 60 * 60 * 1000;
// Googlevideo URLs carry their own `expire`; stay a minute inside it.
const URL_SAFETY_MS = 60_000;
// Untrusted path/query input can be long, but tokens are created by us: anything past this is junk.
const MAX_TOKEN_LENGTH = 8192;

let signingKey: Buffer | null = null;
let warnedNoKey = false;

function getKey(): Buffer {
  if (signingKey) return signingKey;
  const fromEnv = process.env.STREAM_SIGNING_KEY;
  if (fromEnv && fromEnv.length >= 16) {
    // AES-256 needs exactly 32 bytes; the env value is a passphrase of any length >= 16.
    signingKey = createHash('sha256').update(fromEnv, 'utf8').digest();
  } else {
    if (!warnedNoKey) {
      console.warn('STREAM_SIGNING_KEY is not set; relay tokens only work on the instance that issued them');
      warnedNoKey = true;
    }
    signingKey = randomBytes(32);
  }
  return signingKey;
}

type TokenPayload = { u: string; e: number };

const IV_BYTES = 12;
const TAG_BYTES = 16;

function sign(url: string, expiresAt: number): string {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', getKey(), iv);
  const sealed = Buffer.concat([cipher.update(gzipSync(Buffer.from(JSON.stringify({ u: url, e: expiresAt })))), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), sealed]).toString('base64url');
}

/** Opens and checks expiry; null when the token is invalid, tampered with, expired, or not ours. */
function verify(token: string): TokenPayload | null {
  if (!token || token.length > MAX_TOKEN_LENGTH) return null;

  let payload: TokenPayload;
  try {
    const raw = Buffer.from(token, 'base64url');
    if (raw.length <= IV_BYTES + TAG_BYTES) return null;
    const decipher = createDecipheriv('aes-256-gcm', getKey(), raw.subarray(0, IV_BYTES));
    decipher.setAuthTag(raw.subarray(IV_BYTES, IV_BYTES + TAG_BYTES));
    const plain = Buffer.concat([decipher.update(raw.subarray(IV_BYTES + TAG_BYTES)), decipher.final()]);
    payload = JSON.parse(gunzipSync(plain).toString()) as TokenPayload;
  } catch {
    // Bad base64, wrong key, or a failed auth tag all land here.
    return null;
  }
  if (typeof payload.u !== 'string' || !payload.u || typeof payload.e !== 'number') return null;
  if (payload.e <= Date.now()) return null;
  return payload;
}

/** Stays a minute inside an upstream `expire` when there is one, so a token never outlives its URL. */
function expiresAtFor(url: string, ttlMs: number): number {
  const fallback = Date.now() + ttlMs;
  try {
    const expire = Number(new URL(url).searchParams.get('expire'));
    if (Number.isFinite(expire) && expire > 0) return Math.min(fallback, expire * 1000 - URL_SAFETY_MS);
  } catch {}
  return fallback;
}

/** A same-origin relay URL for an upstream stream; the stream route verifies the token and relays. */
export function registerStream(url: string, ttlMs: number = STREAM_TTL_MS): string {
  return `/api/music/stream/${sign(url, expiresAtFor(url, ttlMs))}`;
}

/** A same-origin relay URL for an HLS media playlist; segments are rewritten against the same token. */
export function registerHlsPlaylist(url: string, ttlMs: number = STREAM_TTL_MS): string {
  return `/api/music/hls/${sign(url, expiresAtFor(url, ttlMs))}`;
}

/** The upstream URL behind a valid relay token, or null. */
export function verifyRelayToken(token: string): string | null {
  return verify(token)?.u ?? null;
}

/**
 * HLS media playlists are rewritten to `/api/music/hls/<token>/<index>`, so the segment list has to
 * come from somewhere. It is rebuilt from the signed playlist URL (one upstream fetch) and memoized
 * per instance — the memo is only an optimization; any instance can rebuild it from the token.
 */
type PlaylistMemo = { body: string; segments: string[]; expiresAt: number };
const playlistMemo = new Map<string, PlaylistMemo>();
const PLAYLIST_MEMO_LIMIT = 200;

function purgePlaylistMemo() {
  const now = Date.now();
  for (const [token, entry] of playlistMemo) {
    if (entry.expiresAt <= now) playlistMemo.delete(token);
  }
  while (playlistMemo.size >= PLAYLIST_MEMO_LIMIT) {
    playlistMemo.delete(playlistMemo.keys().next().value as string);
  }
}

async function buildPlaylist(token: string, url: string, expiresAt: number): Promise<PlaylistMemo> {
  const upstream = await fetch(url, { headers: { Accept: '*/*' } });
  if (!upstream.ok) throw new Error(`HLS playlist upstream ${upstream.status}`);

  const segments: string[] = [];
  const rewrite = (uri: string) => {
    segments.push(new URL(uri, url).toString());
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

  purgePlaylistMemo();
  const memo: PlaylistMemo = { body, segments, expiresAt };
  playlistMemo.set(token, memo);
  return memo;
}

async function playlistFor(token: string): Promise<PlaylistMemo> {
  const payload = verify(token);
  if (!payload) throw new RelayTokenError('Playlist token expired or missing');

  const memo = playlistMemo.get(token);
  if (memo && memo.expiresAt > Date.now()) return memo;
  return buildPlaylist(token, payload.u, payload.e);
}

export class RelayTokenError extends Error {}

/** The rewritten playlist body for a valid playlist token. Throws RelayTokenError for a bad token. */
export async function hlsPlaylistBody(token: string): Promise<string> {
  return (await playlistFor(token)).body;
}

/** The upstream URL of segment `index` for a valid playlist token, or null when there is no such segment. */
export async function hlsSegmentUrl(token: string, index: number): Promise<string | null> {
  return (await playlistFor(token)).segments[index] ?? null;
}
