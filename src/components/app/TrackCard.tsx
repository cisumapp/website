'use client';

import { Cover, VinylStatic } from './Vinyl';
import { providerLabel } from '@/lib/music/providers';
import type { MusicTrack } from '@/lib/music/types';

/** Which source a result came from, in plain text (colour is never the only signal). */
export function ProviderChip({ provider }: { provider: string }) {
  return (
    <span className="shrink-0 rounded-full bg-fill-strong px-2 py-0.5 text-[11px] font-medium leading-4 text-ink-2">
      {providerLabel(provider)}
    </span>
  );
}

type CardProps = { track: MusicTrack; active: boolean; onPlay: () => void };

/** Shelf item: cover sleeve with the record sliding out of it, as on the iOS Home. */
export function TrackCard({ track, active, onPlay }: CardProps) {
  return (
    <button
      type="button"
      onClick={onPlay}
      aria-label={`Play ${track.title} by ${track.artist}`}
      aria-current={active || undefined}
      className="track-card pressable focus-ring block rounded-2xl text-left"
      style={{ width: 'var(--cover)' }}
    >
      <div className="card-art">
        <div className="card-art__record">
          <VinylStatic cover={track.coverArt} seed={track.title} />
        </div>
        <div className="card-art__sleeve">
          <Cover src={track.coverArt} seed={track.title} />
        </div>
      </div>
      <p className={`mt-2.5 h-5 truncate text-[15px] font-semibold leading-5 ${active ? 'text-link' : 'text-ink'}`}>{track.title}</p>
      <p className="h-4 truncate text-[13px] leading-4 text-ink-2">
        {track.artist} <span className="tnum text-ink-3">{track.duration}</span>
      </p>
    </button>
  );
}

/** Reserved space for a TrackCard while data loads: same box, same text lines. */
export function TrackCardSkeleton() {
  return (
    <div style={{ width: 'var(--cover)' }} aria-hidden>
      <div className="skeleton" style={{ width: 'var(--cover)', height: 'var(--cover)', borderRadius: 14 }} />
      <div className="skeleton mt-2.5 h-5 w-3/4" />
      <div className="skeleton mt-0.5 h-4 w-1/2" />
    </div>
  );
}

type RowProps = { track: MusicTrack; active: boolean; busy: boolean; onPlay: () => void };

/** List item for search results and the library. Fixed 64px so streaming results don't reflow. */
export function TrackRow({ track, active, busy, onPlay }: RowProps) {
  return (
    <button
      type="button"
      onClick={onPlay}
      aria-label={`Play ${track.title} by ${track.artist}`}
      aria-current={active || undefined}
      className="pressable focus-ring flex h-16 w-full items-center gap-3 rounded-2xl px-2 text-left hover:bg-fill"
    >
      <div className="size-12 shrink-0 overflow-hidden rounded-lg">
        <Cover src={track.coverArt} seed={track.title} />
      </div>
      <div className="min-w-0 flex-1">
        <p className={`truncate text-[15px] font-semibold leading-5 ${active ? 'text-link' : 'text-ink'}`}>{track.title}</p>
        <p className="truncate text-[13px] leading-4 text-ink-2">
          {track.artist}
          {track.albumTitle ? ` · ${track.albumTitle}` : ''}
        </p>
      </div>
      <ProviderChip provider={track.provider} />
      <span className="tnum w-11 shrink-0 text-right text-[13px] text-ink-3">{busy ? '…' : track.duration}</span>
    </button>
  );
}

export function TrackRowSkeleton() {
  return (
    <div className="flex h-16 items-center gap-3 px-2" aria-hidden>
      <div className="skeleton size-12 shrink-0" />
      <div className="flex-1">
        <div className="skeleton h-5 w-2/5" />
        <div className="skeleton mt-1 h-4 w-1/4" />
      </div>
      <div className="skeleton h-5 w-16 rounded-full" />
      <div className="skeleton h-4 w-11" />
    </div>
  );
}
