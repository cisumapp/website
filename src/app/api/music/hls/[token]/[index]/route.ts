import { NextRequest, NextResponse } from 'next/server';
import { getStreamEntry } from '@/lib/music/runtime';
import { relayUpstream } from '@/lib/music/relay';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest, context: { params: Promise<{ token: string; index: string }> }) {
  const { token, index } = await context.params;
  const upstream = getStreamEntry(token)?.segments?.[Number(index)];
  if (!upstream) {
    return NextResponse.json({ error: 'Segment not found' }, { status: 404 });
  }

  return relayUpstream(request, upstream, 'video/mp4');
}
