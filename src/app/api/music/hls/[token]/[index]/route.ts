import { NextRequest, NextResponse } from 'next/server';
import { RelayTokenError, hlsSegmentUrl } from '@/lib/music/tokens';
import { relayUpstream } from '@/lib/music/relay';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest, context: { params: Promise<{ token: string; index: string }> }) {
  const { token, index } = await context.params;

  let upstream: string | null;
  try {
    upstream = await hlsSegmentUrl(token, Number(index));
  } catch (error) {
    if (error instanceof RelayTokenError) {
      return NextResponse.json({ error: 'Segment token expired or missing' }, { status: 404 });
    }
    console.error('HLS segment relay failed:', error);
    return NextResponse.json({ error: 'Playlist unavailable' }, { status: 502 });
  }

  if (!upstream) {
    return NextResponse.json({ error: 'Segment not found' }, { status: 404 });
  }

  return relayUpstream(request, upstream, 'video/mp4');
}
