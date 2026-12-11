import { NextResponse } from 'next/server';

const UPSTREAM_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

const CHUNK = 1024 * 1024;

/** Streams an upstream audio URL to the browser, forwarding Range so seeking works. */
export async function relayUpstream(request: Request, upstreamUrl: string, fallbackType = 'audio/mpeg'): Promise<Response> {
  try {
    const headers = new Headers({ 'User-Agent': UPSTREAM_UA, Accept: '*/*' });
    // googlevideo answers an open-ended "bytes=N-" with 403 but serves a bounded slice, and browsers
    // open every audio element with "bytes=0-". Bounding it keeps playback going (the browser then
    // asks for the next slice) wherever the upstream allows it.
    const range = request.headers.get('range')?.replace(/^bytes=(\d+)-$/, (_m, from: string) => `bytes=${from}-${Number(from) + CHUNK - 1}`);
    if (range) headers.set('Range', range);

    const upstream = await fetch(upstreamUrl, { headers, method: 'GET' });

    const out = new Headers();
    out.set('Content-Type', upstream.headers.get('Content-Type') || fallbackType);
    out.set('Cache-Control', 'no-store');
    out.set('Accept-Ranges', upstream.headers.get('Accept-Ranges') || 'bytes');
    for (const name of ['Content-Range', 'Content-Length']) {
      const value = upstream.headers.get(name);
      if (value) out.set(name, value);
    }

    return new NextResponse(upstream.body, { status: upstream.status, statusText: upstream.statusText, headers: out });
  } catch (error) {
    console.error('Music stream relay failed:', error);
    return NextResponse.json({ error: 'Stream relay failed' }, { status: 500 });
  }
}
