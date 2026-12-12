import { NextRequest, NextResponse } from 'next/server';
import { resolveStream, resolveStreamByMatch } from '@/lib/music/runtime';
import { YOUTUBE_PROVIDER, resolveYouTubeStream } from '@/lib/music/youtube';

// Order the wasm providers are tried when a track's own source fails. Qobuz last: from Vercel (bom1)
// its stream resolve fails ("fetch failed") and Kuwo's search does too; QQMusic answers there.
const FALLBACK_PROVIDERS = ['qqmusic', 'tidal', 'kuwo', 'qobuz'];

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
// A cold instance also runs the BotGuard minter (~5 s) and can fall back to a wasm search (up to
// 20 s) plus play, so give it a minute and make the wasm work stop short of that (BUDGET_MS) so the
// route answers with its own error instead of Vercel killing it with a bare 504.
export const maxDuration = 60;
const BUDGET_MS = 55_000;

export async function POST(request: NextRequest) {
  const deadline = Date.now() + BUDGET_MS;
  try {
    const body = await request.json().catch(() => ({}));
    const provider = typeof body.provider === 'string' ? body.provider.trim() : '';
    const trackId = typeof body.trackId === 'string' ? body.trackId.trim() : '';

    if (!provider || !trackId) {
      return NextResponse.json({ error: 'Missing provider or trackId' }, { status: 400 });
    }

    const title = typeof body.title === 'string' ? body.title.trim() : '';
    const artist = typeof body.artist === 'string' ? body.artist.trim() : '';
    // YouTube has its own session; it never waits behind the wasm queue.
    if (provider.toLowerCase() === YOUTUBE_PROVIDER) {
      try {
        return NextResponse.json({ playback: await resolveYouTubeStream(trackId, { title, artist }) });
      } catch (error) {
        // YouTube is bot-gated on datacenter IPs (Vercel), so when it can't stream, play the same
        // song from a wasm provider instead of failing. Needs a title to search on.
        const query = `${artist} ${title}`.trim();
        if (!query) throw error;
        console.warn('YouTube stream failed, trying wasm providers:', error instanceof Error ? error.message : error);
        return NextResponse.json({ playback: await resolveStreamByMatch(query, { title, artist }, FALLBACK_PROVIDERS, deadline) });
      }
    }

    const playback = await resolveStream(provider, trackId, `${artist} ${title}`.trim() || undefined, { title, artist }, deadline);
    return NextResponse.json({ playback });
  } catch (error) {
    console.error('Music play relay failed:', error);
    const detail = process.env.NODE_ENV !== 'production' && error instanceof Error ? error.message : undefined;
    return NextResponse.json({ error: 'Playback resolution failed', detail }, { status: 500 });
  }
}