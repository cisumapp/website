'use client';

import { motion, useReducedMotion } from 'framer-motion';
import { Home, Library, Search } from 'lucide-react';
import { VinylSpinning } from './Vinyl';
import { PlayPauseIcon } from './NowPlaying';
import { usePlayer } from './PlayerProvider';

export type Tab = 'home' | 'search' | 'library';

const TABS: { id: Tab; label: string; Icon: typeof Home }[] = [
  { id: 'home', label: 'Home', Icon: Home },
  { id: 'search', label: 'Search', Icon: Search },
  { id: 'library', label: 'Library', Icon: Library },
];

/**
 * The floating glass pill: the mini player over the tab bar, one object as in the iOS app.
 * Its height is constant (the player row shows an idle state instead of disappearing) so
 * nothing above it moves when the first track starts.
 */
export function FloatingBar({ tab, onTab, onOpenPlayer }: { tab: Tab; onTab: (tab: Tab) => void; onOpenPlayer: () => void }) {
  const { track, status, isPlaying, toggle, next } = usePlayer();
  const reduce = useReducedMotion();

  return (
    <nav
      aria-label="cisum"
      className="glass fixed inset-x-0 z-50 mx-auto w-[min(calc(100%-24px),560px)] rounded-[30px] p-2"
      style={{ bottom: 'max(12px, env(safe-area-inset-bottom))' }}
    >
      <div className="flex h-16 items-center gap-2 rounded-[22px]">
        <button
          type="button"
          onClick={onOpenPlayer}
          disabled={!track}
          aria-label={track ? `Open player: ${track.title}` : 'Nothing playing'}
          className="pressable focus-ring flex h-full min-w-0 flex-1 items-center gap-3 rounded-[22px] pl-2 pr-1 text-left disabled:cursor-default"
        >
          <VinylSpinning cover={track?.coverArt} seed={track?.title ?? 'cisum'} spinning={isPlaying} className="size-12 shrink-0" />
          <span className="min-w-0 flex-1">
            <span className="block h-5 truncate text-[15px] font-semibold leading-5 text-ink">{track ? track.title : 'Not playing'}</span>
            <span className="block h-4 truncate text-[13px] leading-4 text-ink-2">
              {track ? (status === 'error' ? 'Could not play' : track.artist) : 'Pick something to spin'}
            </span>
          </span>
        </button>
        <button
          type="button"
          onClick={toggle}
          disabled={!track}
          aria-label={isPlaying ? 'Pause' : 'Play'}
          className="pressable focus-ring flex size-11 shrink-0 items-center justify-center rounded-full text-ink hover:bg-fill disabled:opacity-40"
        >
          <PlayPauseIcon status={status} />
        </button>
        <button
          type="button"
          onClick={next}
          disabled={!track}
          aria-label="Next"
          className="pressable focus-ring flex size-11 shrink-0 items-center justify-center rounded-full text-ink hover:bg-fill disabled:opacity-40"
        >
          <svg viewBox="0 0 24 24" className="size-6 fill-current" aria-hidden>
            <path d="M5 5.5v13a1 1 0 0 0 1.55.83l9-6.5a1 1 0 0 0 0-1.66l-9-6.5A1 1 0 0 0 5 5.5ZM17 5h2v14h-2z" />
          </svg>
        </button>
      </div>

      <div role="tablist" className="mt-1 grid grid-cols-3 gap-1 border-t border-line pt-1">
        {TABS.map(({ id, label, Icon }) => {
          const active = tab === id;
          return (
            <button
              key={id}
              role="tab"
              type="button"
              aria-selected={active}
              onClick={() => onTab(id)}
              className={`focus-ring pressable relative flex h-12 flex-col items-center justify-center gap-0.5 rounded-[18px] text-[11px] font-semibold ${active ? 'text-ink' : 'text-ink-2'}`}
            >
              {active && (
                <motion.span
                  layoutId="tab-highlight"
                  className="absolute inset-0 rounded-[18px] bg-fill-strong"
                  transition={reduce ? { duration: 0 } : { type: 'spring', stiffness: 500, damping: 38 }}
                />
              )}
              <Icon className="relative size-5" aria-hidden />
              <span className="relative">{label}</span>
            </button>
          );
        })}
      </div>
    </nav>
  );
}
