import type { MusicTrack, ResolvedStreamPayload } from './types';

/** Stable identity of a result across providers. */
export const trackKey = (track: Pick<MusicTrack, 'provider' | 'trackId'>) =>
  `${track.provider.toUpperCase()}:${track.trackId}`;

/** "3:08" or "1:02:03" to seconds; 0 when the provider sent nothing usable. */
export function parseDuration(text: string | undefined): number {
  if (!text) return 0;
  const parts = text.split(':').map(Number);
  if (parts.some((n) => !Number.isFinite(n))) return 0;
  return parts.reduce((total, n) => total * 60 + n, 0);
}

export function formatClock(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const whole = Math.floor(seconds);
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
}

/**
 * Federated search. The server streams one NDJSON line per provider that answers, so results
 * appear as they arrive; `onTracks` is called with each batch. Resolves when every provider
 * has answered (or the server's deadline passed). Abort to abandon.
 */
export async function searchStream(
  query: string,
  onTracks: (tracks: MusicTrack[]) => void,
  signal?: AbortSignal,
): Promise<void> {
  const response = await fetch('/api/music/search', {
    method: 'POST',
    cache: 'no-store',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ query }),
    signal,
  });

  if (!response.ok || !response.body) {
    throw new Error(`Search failed (${response.status})`);
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  const handleLine = (line: string) => {
    if (!line.trim()) return;
    const chunk = JSON.parse(line) as { tracks?: MusicTrack[]; error?: string };
    if (chunk.error) throw new Error(chunk.error);
    if (chunk.tracks?.length) {
      onTracks(
        chunk.tracks.map((track) => ({
          ...track,
          provider: (track.provider || 'UNKNOWN').toUpperCase(),
          // Some providers report 0:00 when they don't know the length.
          duration: parseDuration(track.duration) > 0 ? track.duration : '',
        })),
      );
    }
  };

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    lines.forEach(handleLine);
  }
  handleLine(buffer);
}

/** Asks the server to resolve a playable (proxied) stream URL for a searched track. */
export async function resolvePlayback(
  track: Pick<MusicTrack, 'provider' | 'trackId' | 'title' | 'artist'>,
  signal?: AbortSignal,
): Promise<ResolvedStreamPayload> {
  const response = await fetch('/api/music/play', {
    method: 'POST',
    cache: 'no-store',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ provider: track.provider, trackId: track.trackId, title: track.title, artist: track.artist }),
    signal,
  });

  if (!response.ok) {
    throw new Error(`Could not start playback (${response.status})`);
  }

  const payload = (await response.json()) as { playback?: ResolvedStreamPayload };
  if (!payload.playback) throw new Error('Playback response was empty');
  return { ...payload.playback, provider: payload.playback.provider.toUpperCase() };
}
