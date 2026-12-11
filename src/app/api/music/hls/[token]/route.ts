import { NextRequest, NextResponse } from 'next/server';
import { RelayTokenError, hlsPlaylistBody } from '@/lib/music/tokens';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Serves an HLS media playlist with every segment rewritten to `/api/music/hls/<token>/<index>`.
 * googlevideo URLs are locked to this server's IP, so the browser can only get segments through us.
 * The token carries the signed upstream playlist URL, so any instance can serve any token.
 */
export async function GET(_request: NextRequest, context: { params: Promise<{ token: string }> }) {
  const { token } = await context.params;

  try {
    const body = await hlsPlaylistBody(token);
    return new NextResponse(body, {
      headers: { 'Content-Type': 'application/vnd.apple.mpegurl', 'Cache-Control': 'no-store' },
    });
  } catch (error) {
    if (error instanceof RelayTokenError) {
      return NextResponse.json({ error: 'Playlist token expired or missing' }, { status: 404 });
    }
    console.error('HLS playlist relay failed:', error);
    return NextResponse.json({ error: 'Playlist unavailable' }, { status: 502 });
  }
}
