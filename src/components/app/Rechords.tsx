'use client';

import { useMemo } from 'react';
import { ChevronRight } from 'lucide-react';
import { VinylStatic } from './Vinyl';
import { useHistory } from '@/lib/music/history';

/** Home banner: gold on the dark Rechords card, same in light and dark as in the app. */
export function RechordsBanner({ onOpen }: { onOpen: () => void }) {
  return (
    <button
      type="button"
      onClick={onOpen}
      className="pressable focus-ring mx-5 flex h-24 w-[calc(100%-40px)] items-center gap-4 rounded-[20px] px-4 text-left"
      style={{ background: 'var(--c-rechords-card)', color: 'var(--c-rechords-gold)' }}
    >
      <VinylStatic seed="rechords" className="size-16 shrink-0" />
      <span className="min-w-0 flex-1">
        <span className="block text-[17px] font-semibold leading-6">cisum Rechords</span>
        <span className="block text-[15px] leading-5" style={{ color: 'var(--c-rechords-text-2)' }}>
          Your listening recap
        </span>
      </span>
      <ChevronRight className="size-4 shrink-0" style={{ color: 'var(--c-rechords-text-2)' }} aria-hidden />
    </button>
  );
}

function Stat({ value, label }: { value: string; label: string }) {
  return (
    <div className="flex-1 rounded-2xl p-4" style={{ background: 'color-mix(in srgb, var(--c-rechords-text) 8%, transparent)' }}>
      <p className="tnum text-3xl font-bold leading-9" style={{ color: 'var(--c-rechords-gold)' }}>
        {value}
      </p>
      <p className="text-[13px] leading-4" style={{ color: 'var(--c-rechords-text-2)' }}>
        {label}
      </p>
    </div>
  );
}

/** The recap itself: totals and favourites from this browser's history. */
export function RechordsContent() {
  const history = useHistory();

  const recap = useMemo(() => {
    const minutes = Math.round(history.reduce((sum, e) => sum + e.listenedSeconds, 0) / 60);
    const plays = history.reduce((sum, e) => sum + e.plays, 0);
    const byArtist = new Map<string, number>();
    history.forEach((e) => byArtist.set(e.artist, (byArtist.get(e.artist) ?? 0) + e.plays));
    const topArtists = [...byArtist.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3);
    const topSongs = [...history].sort((a, b) => b.plays - a.plays || b.listenedSeconds - a.listenedSeconds).slice(0, 5);
    return { minutes, plays, topArtists, topSongs };
  }, [history]);

  return (
    <div className="min-h-full px-6 pb-10 pt-2" style={{ background: 'var(--c-rechords-card)', color: 'var(--c-rechords-text)' }}>
      <h2 className="text-center text-2xl italic leading-8" style={{ color: 'var(--c-rechords-gold)', fontFamily: 'Georgia, "Times New Roman", serif' }}>
        cisum ★Rechords★
      </h2>
      <p className="mt-1 text-center text-[13px]" style={{ color: 'var(--c-rechords-text-2)' }}>
        What you played in this browser. Other devices and services aren&apos;t counted.
      </p>

      <div className="mt-6 flex gap-3">
        <Stat value={recap.minutes.toLocaleString()} label="minutes listened" />
        <Stat value={recap.plays.toLocaleString()} label="plays" />
      </div>

      {history.length === 0 ? (
        <p className="mt-10 text-center text-[15px]" style={{ color: 'var(--c-rechords-text-2)' }}>
          Play a few songs and your recap fills in here.
        </p>
      ) : (
        <>
          <h3 className="mt-8 text-[13px] font-semibold uppercase tracking-wide" style={{ color: 'var(--c-rechords-text-2)' }}>
            Top artists
          </h3>
          <ol className="mt-2 space-y-1">
            {recap.topArtists.map(([artist, plays], i) => (
              <li key={artist} className="flex h-10 items-center gap-3">
                <span className="tnum w-5 text-[15px]" style={{ color: 'var(--c-rechords-gold)' }}>{i + 1}</span>
                <span className="min-w-0 flex-1 truncate text-[15px]">{artist}</span>
                <span className="tnum text-[13px]" style={{ color: 'var(--c-rechords-text-2)' }}>{plays} plays</span>
              </li>
            ))}
          </ol>

          <h3 className="mt-6 text-[13px] font-semibold uppercase tracking-wide" style={{ color: 'var(--c-rechords-text-2)' }}>
            Top songs
          </h3>
          <ol className="mt-2 space-y-1">
            {recap.topSongs.map((song, i) => (
              <li key={song.key} className="flex h-12 items-center gap-3">
                <span className="tnum w-5 text-[15px]" style={{ color: 'var(--c-rechords-gold)' }}>{i + 1}</span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[15px] leading-5">{song.title}</span>
                  <span className="block truncate text-[13px] leading-4" style={{ color: 'var(--c-rechords-text-2)' }}>{song.artist}</span>
                </span>
                <span className="tnum text-[13px]" style={{ color: 'var(--c-rechords-text-2)' }}>{song.plays}×</span>
              </li>
            ))}
          </ol>
        </>
      )}
    </div>
  );
}
