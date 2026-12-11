import { NextRequest, NextResponse } from 'next/server';
import { verifyRelayToken } from '@/lib/music/tokens';
import { relayUpstream } from '@/lib/music/relay';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest, context: { params: Promise<{ token: string }> }) {
  const { token } = await context.params;
  const streamUrl = verifyRelayToken(token);

  if (!streamUrl) {
    return NextResponse.json({ error: 'Stream token expired or missing' }, { status: 404 });
  }

  return relayUpstream(request, streamUrl);
}
