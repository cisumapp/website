'use client';

import { useRef, useState } from 'react';
import { motion, useReducedMotion } from 'framer-motion';
import { Pause, Play, SkipBack, SkipForward } from 'lucide-react';
import { Cover, VinylSpinning } from './Vinyl';
import { ProviderChip } from './TrackCard';
import { usePlayer, usePlaybackClock } from './PlayerProvider';
import { formatClock } from '@/lib/music/client';

/** Draggable progress. The thumb is under the pointer 1:1 while held; the seek happens on release. */
function Scrubber() {
  const { seek, track } = usePlayer();
  const { current, duration } = usePlaybackClock();
  const barRef = useRef<HTMLDivElement>(null);
  const [dragFraction, setDragFraction] = useState<number | null>(null);

  const fractionFromEvent = (clientX: number) => {
    const rect = barRef.current!.getBoundingClientRect();
    return Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
  };

  const shown = dragFraction ?? (duration > 0 ? Math.min(1, current / duration) : 0);
  const shownSeconds = dragFraction === null ? current : dragFraction * duration;

  return (
    <div className="px-1">
      <div
        ref={barRef}
        role="slider"
        tabIndex={track ? 0 : -1}
        aria-label="Seek"
        aria-valuemin={0}
        aria-valuemax={Math.round(duration)}
        aria-valuenow={Math.round(shownSeconds)}
        aria-valuetext={`${formatClock(shownSeconds)} of ${formatClock(duration)}`}
        className="focus-ring group relative flex h-8 cursor-pointer items-center"
        style={{ touchAction: 'none' }}
        onPointerDown={(e) => {
          if (!track || duration <= 0) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          setDragFraction(fractionFromEvent(e.clientX));
        }}
        onPointerMove={(e) => dragFraction !== null && setDragFraction(fractionFromEvent(e.clientX))}
        onPointerUp={(e) => {
          if (dragFraction === null) return;
          seek(fractionFromEvent(e.clientX) * duration);
          setDragFraction(null);
        }}
        onPointerCancel={() => setDragFraction(null)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowRight') seek(current + 5);
          if (e.key === 'ArrowLeft') seek(current - 5);
        }}
      >
        <div className="h-1.5 w-full overflow-hidden rounded-full bg-fill-strong">
          <div className="h-full origin-left rounded-full bg-ink" style={{ transform: `scaleX(${shown})` }} />
        </div>
        <div
          className="absolute top-1/2 size-4 -translate-x-1/2 -translate-y-1/2 rounded-full bg-ink shadow-md"
          style={{ left: `${shown * 100}%`, transform: `translate(-50%, -50%) scale(${dragFraction === null ? 1 : 1.25})`, transition: 'transform 160ms var(--spring)' }}
        />
      </div>
      <div className="tnum flex justify-between text-[13px] text-ink-2">
        <span>{formatClock(shownSeconds)}</span>
        <span>{duration > 0 ? `-${formatClock(Math.max(0, duration - shownSeconds))}` : '–:––'}</span>
      </div>
    </div>
  );
}

export function PlayPauseIcon({ status }: { status: string }) {
  if (status === 'loading') {
    return (
      <motion.svg viewBox="0 0 24 24" className="size-7" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" animate={{ rotate: 360 }} transition={{ repeat: Infinity, ease: 'linear', duration: 0.9 }} aria-hidden>
        <path d="M12 3a9 9 0 1 0 9 9" />
      </motion.svg>
    );
  }
  return status === 'playing' ? <Pause className="size-7 fill-current" /> : <Play className="size-7 translate-x-px fill-current" />;
}

/** Full player: the sleeve with the record that slides out and spins while playing. */
export function NowPlayingContent() {
  const { track, status, error, isPlaying, toggle, next, previous } = usePlayer();
  const reduce = useReducedMotion();
  const out = isPlaying || status === 'loading';

  if (!track) return null;

  return (
    <div className="flex min-h-full flex-col gap-6 px-6 pb-8 pt-4">
      <div className="relative mx-auto aspect-[1.35/1] w-full max-w-[420px]">
        <motion.div
          className="absolute right-0 top-[5%] w-[64%]"
          animate={{ x: out ? '0%' : '-34%' }}
          transition={reduce ? { duration: 0 } : { type: 'spring', stiffness: 120, damping: 17 }}
        >
          <VinylSpinning cover={track.coverArt} seed={track.title} spinning={isPlaying} />
        </motion.div>
        <div className="absolute inset-y-0 left-0 w-[64%] overflow-hidden rounded-2xl shadow-[0_18px_40px_-14px_var(--c-shadow)]">
          <Cover src={track.coverArt} seed={track.title} />
        </div>
      </div>

      <div className="min-w-0 text-center">
        <h2 className="truncate text-xl font-bold leading-7">{track.title}</h2>
        <p className="mt-0.5 truncate text-base leading-6 text-ink-2">{track.artist}</p>
        <div className="mt-2 flex h-5 items-center justify-center gap-2">
          <ProviderChip provider={track.provider} />
          {track.albumTitle && <span className="max-w-[55%] truncate text-[13px] text-ink-3">{track.albumTitle}</span>}
        </div>
      </div>

      <Scrubber />

      <div className="flex items-center justify-center gap-6">
        <button type="button" onClick={previous} aria-label="Previous" className="pressable focus-ring flex size-14 items-center justify-center rounded-full text-ink hover:bg-fill">
          <SkipBack className="size-7 fill-current" />
        </button>
        <button
          type="button"
          onClick={toggle}
          aria-label={isPlaying ? 'Pause' : 'Play'}
          className="pressable focus-ring flex size-[72px] items-center justify-center rounded-full bg-brand text-on-brand"
        >
          <PlayPauseIcon status={status} />
        </button>
        <button type="button" onClick={next} aria-label="Next" className="pressable focus-ring flex size-14 items-center justify-center rounded-full text-ink hover:bg-fill">
          <SkipForward className="size-7 fill-current" />
        </button>
      </div>

      <p role="status" className="min-h-5 text-center text-sm text-danger">
        {status === 'error' ? error : ''}
      </p>
    </div>
  );
}
