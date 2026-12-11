import { NextRequest, NextResponse } from 'next/server';
import { searchTracksStream } from '@/lib/music/runtime';
import { prefetchYouTubeStream, searchYouTube } from '@/lib/music/youtube';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

async function readQuery(request: NextRequest) {
  if (request.method === 'GET') {
    return request.nextUrl.searchParams.get('query')?.trim() ?? '';
  }

  const body = await request.json().catch(() => ({}));
  return typeof body.query === 'string' ? body.query.trim() : '';
}

async function handleSearch(request: NextRequest) {
  try {
    const query = await readQuery(request);

    if (!query) {
      return new Response(JSON.stringify({ error: 'Missing query' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    const encoder = new TextEncoder();
    const stream = new ReadableStream({
      async start(controller) {
        // The client may hang up mid-search; enqueue/close on a cancelled stream throw.
        const send = (payload: unknown) => {
          try {
            controller.enqueue(encoder.encode(JSON.stringify(payload) + '\n'));
          } catch {}
        };

        try {
          // YouTube answers in well under a second and does not use the wasm queue, so it runs
          // alongside the wasm search instead of ahead of or behind it.
          const youtube = searchYouTube(query)
            .then((tracks) => {
              if (tracks.length > 0) {
                send({ tracks });
                // The top hit is the likeliest tap: have its stream URL ready.
                prefetchYouTubeStream(tracks[0].trackId);
              }
            })
            .catch((error) => console.error('YouTube search failed:', error));

          await Promise.all([searchTracksStream(query, (tracks) => send({ tracks }), request.signal), youtube]);
        } catch (error) {
          console.error('Search streaming failed:', error);
          send({ error: 'Search failed' });
        }

        try {
          controller.close();
        } catch {}
      },
    });

    return new Response(stream, {
      headers: {
        'Content-Type': 'application/x-ndjson',
        'Cache-Control': 'no-cache, no-transform',
        'Connection': 'keep-alive',
      },
    });
  } catch (error) {
    console.error('Music search route failed:', error);
    return new Response(JSON.stringify({ error: 'Search failed' }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' },
    });
  }
}

export async function GET(request: NextRequest) {
  return handleSearch(request);
}

export async function POST(request: NextRequest) {
  return handleSearch(request);
}