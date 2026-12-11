'use client';

import { useEffect, useRef, useState } from 'react';
import { Search as SearchIcon, X } from 'lucide-react';
import { Button, Spinner } from 'glisse';
import { HStack, VStack } from '@swiftuijs/ui';
import posthog from 'posthog-js';
import { TrackCard, TrackCardSkeleton, TrackRow, TrackRowSkeleton } from './TrackCard';
import { RechordsBanner } from './Rechords';
import { usePlayer } from './PlayerProvider';
import { searchStream, trackKey } from '@/lib/music/client';
import { HOME_SEEDS, dedupeTracks, useShelf, type ShelfState } from '@/lib/music/home-feed';
import { useHistory, type HistoryEntry } from '@/lib/music/history';
import type { MusicTrack } from '@/lib/music/types';

const fromHistory = (entry: HistoryEntry): MusicTrack => ({
  title: entry.title,
  artist: entry.artist,
  provider: entry.provider,
  trackId: entry.trackId,
  duration: entry.duration,
  coverArt: entry.coverArt,
  artistImage: entry.artistImage,
  albumTitle: entry.albumTitle,
});

function PageTitle({ children }: { children: React.ReactNode }) {
  return <h1 className="px-5 pt-6 text-[30px] font-bold leading-9 text-ink">{children}</h1>;
}

/** Shelf height is reserved from the first paint: cards, skeletons, an error and an empty note all share it. */
function Shelf({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section aria-label={title}>
      <h2 className="px-5 text-[22px] font-bold leading-7 text-ink">{title}</h2>
      <div className="shelf mt-3" style={{ minHeight: 'calc(var(--cover) + 62px)' }}>
        {children}
      </div>
    </section>
  );
}

function ShelfMessage({ children, action }: { children: React.ReactNode; action?: { label: string; run: () => void } }) {
  return (
    <HStack spacing={12} alignment="center" className="w-full justify-center rounded-2xl border border-line bg-fill px-4 text-center text-[15px] text-ink-2" style={{ height: 'calc(var(--cover) + 50px)' }}>
      <span>{children}</span>
      {action && (
        <Button variant="filled" size="sm" onClick={action.run}>
          {action.label}
        </Button>
      )}
    </HStack>
  );
}

function ApiShelf({ title, shelf, onPlay }: { title: string; shelf: ShelfState & { reload: () => void }; onPlay: (track: MusicTrack, queue: MusicTrack[]) => void }) {
  const { track } = usePlayer();
  const activeKey = track ? trackKey(track) : '';
  return (
    <Shelf title={title}>
      {shelf.status === 'loading' && Array.from({ length: 6 }, (_, i) => <TrackCardSkeleton key={i} />)}
      {shelf.status === 'error' && <ShelfMessage action={{ label: 'Retry', run: shelf.reload }}>Couldn&apos;t load this shelf.</ShelfMessage>}
      {shelf.status === 'ready' &&
        shelf.tracks.map((t) => <TrackCard key={trackKey(t)} track={t} active={trackKey(t) === activeKey} onPlay={() => onPlay(t, shelf.tracks)} />)}
    </Shelf>
  );
}

export function HomeScreen({ onOpenRechords }: { onOpenRechords: () => void }) {
  const { play, track } = usePlayer();
  const history = useHistory();
  // Shelves load one after the other: the server runs one federated search at a time.
  const topSongs = useShelf(HOME_SEEDS.topSongs, true);
  const trending = useShelf(HOME_SEEDS.trending, topSongs.status !== 'loading');

  const recents = dedupeTracks(history.slice(0, 15).map(fromHistory));
  const activeKey = track ? trackKey(track) : '';

  return (
    <VStack spacing={32} alignment="leading" className="w-full pb-6">
      <PageTitle>Home</PageTitle>
      <RechordsBanner onOpen={onOpenRechords} />

      <Shelf title="Jump Back In">
        {recents.length === 0 ? (
          <ShelfMessage>Songs you play show up here.</ShelfMessage>
        ) : (
          recents.map((t) => <TrackCard key={trackKey(t)} track={t} active={trackKey(t) === activeKey} onPlay={() => play(t, recents)} />)
        )}
      </Shelf>

      <ApiShelf title="Top Songs" shelf={topSongs} onPlay={play} />
      <ApiShelf title="Trending" shelf={trending} onPlay={play} />
    </VStack>
  );
}

export function SearchScreen() {
  const { play, track, status } = usePlayer();
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<MusicTrack[]>([]);
  const [phase, setPhase] = useState<'idle' | 'searching' | 'done' | 'error'>('idle');
  const abortRef = useRef<AbortController | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => () => abortRef.current?.abort(), []);

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    const q = query.trim();
    if (!q) return;

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setResults([]);
    setPhase('searching');
    posthog.capture('music_searched', { query: q });

    let collected: MusicTrack[] = [];
    searchStream(
      q,
      (batch) => {
        collected = dedupeTracks(collected.concat(batch));
        setResults(collected);
      },
      controller.signal,
    )
      .then(() => setPhase(collected.length ? 'done' : 'error'))
      .catch(() => !controller.signal.aborted && setPhase('error'));
  };

  const activeKey = track ? trackKey(track) : '';

  return (
    <div className="pb-6">
      <PageTitle>Search</PageTitle>
      <form onSubmit={submit} role="search" className="px-5 pt-4">
        <label className="glass flex h-12 items-center gap-2 rounded-full px-4 focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-[var(--c-focus)]">
          <SearchIcon className="size-5 shrink-0 text-ink-2" aria-hidden />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            type="search"
            enterKeyHint="search"
            autoComplete="off"
            placeholder="Songs, artists, albums"
            aria-label="Search"
            className="min-w-0 flex-1 bg-transparent text-[16px] text-ink outline-none placeholder:text-ink-3 [&::-webkit-search-cancel-button]:hidden"
          />
          {query && (
            <button type="button" aria-label="Clear" className="focus-ring pressable flex size-7 items-center justify-center rounded-full bg-fill-strong text-ink-2" onClick={() => { setQuery(''); inputRef.current?.focus(); }}>
              <X className="size-4" />
            </button>
          )}
        </label>
      </form>

      <div className="px-3 pt-4" style={{ minHeight: '60vh' }} aria-live="polite" aria-busy={phase === 'searching'}>
        {results.map((t) => (
          <TrackRow key={trackKey(t)} track={t} active={trackKey(t) === activeKey} busy={trackKey(t) === activeKey && status === 'loading'} onPlay={() => play(t, results)} />
        ))}
        {phase === 'searching' && <Spinner aria-label="Searching" className="mx-auto mb-2" />}
        {phase === 'searching' && Array.from({ length: results.length ? 2 : 6 }, (_, i) => <TrackRowSkeleton key={i} />)}
        {phase === 'idle' && <p className="px-3 pt-8 text-center text-[15px] text-ink-2">Search across every source at once.</p>}
        {phase === 'error' && <p className="px-3 pt-8 text-center text-[15px] text-ink-2">Nothing came back. Check the spelling or try again.</p>}
      </div>
    </div>
  );
}

export function LibraryScreen() {
  const { play, track, status } = usePlayer();
  const history = useHistory();
  const tracks = history.map(fromHistory);
  const activeKey = track ? trackKey(track) : '';

  return (
    <div className="pb-6">
      <PageTitle>Library</PageTitle>
      <p className="px-5 pt-1 text-[15px] text-ink-2">Everything you&apos;ve played in this browser, newest first.</p>
      <div className="px-3 pt-3" style={{ minHeight: '60vh' }}>
        {tracks.length === 0 && <p className="px-3 pt-8 text-center text-[15px] text-ink-2">Nothing yet. Play a song and it lands here.</p>}
        {tracks.map((t) => (
          <TrackRow key={trackKey(t)} track={t} active={trackKey(t) === activeKey} busy={trackKey(t) === activeKey && status === 'loading'} onPlay={() => play(t, tracks)} />
        ))}
      </div>
    </div>
  );
}
