import { NextRequest, NextResponse } from 'next/server';
import { resolveStream } from '@/lib/music/runtime';
import { YOUTUBE_PROVIDER, resolveYouTubeStream } from '@/lib/music/youtube';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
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
      return NextResponse.json({ playback: await resolveYouTubeStream(trackId, { title, artist }) });
    }

    const playback = await resolveStream(provider, trackId, `${artist} ${title}`.trim() || undefined, { title, artist });
    return NextResponse.json({ playback });
  } catch (error) {
    console.error('Music play relay failed:', error);
    const detail = process.env.NODE_ENV !== 'production' && error instanceof Error ? error.message : undefined;
    return NextResponse.json({ error: 'Playback resolution failed', detail }, { status: 500 });
  }
}