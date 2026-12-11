'use client';

import { useState } from 'react';
import 'glisse/styles.css';
import '@swiftuijs/ui/style/index.css';
import { FloatingBar, type Tab } from '@/components/app/FloatingBar';
import { NowPlayingContent } from '@/components/app/NowPlaying';
import { PlayerProvider, usePlayer } from '@/components/app/PlayerProvider';
import { RechordsContent } from '@/components/app/Rechords';
import { HomeScreen, LibraryScreen, SearchScreen } from '@/components/app/Screens';
import { Sheet } from '@/components/app/Sheet';

function Player() {
  const { track } = usePlayer();
  const [tab, setTab] = useState<Tab>('home');
  const [sheet, setSheet] = useState<'player' | 'rechords' | null>(null);
  const close = () => setSheet(null);

  return (
    <div data-theme="auto" className="relative min-h-dvh bg-page text-ink">
      {/* Atmosphere: one soft pool of the accent colour behind the page title. */}
      <div aria-hidden className="pointer-events-none absolute inset-x-0 top-0 h-[420px]" style={{ background: 'radial-gradient(60% 100% at 50% 0%, var(--c-glow), transparent)' }} />

      <main className="relative mx-auto w-full max-w-[1200px]" style={{ paddingBottom: 'calc(180px + env(safe-area-inset-bottom))' }}>
        {tab === 'home' && <HomeScreen onOpenRechords={() => setSheet('rechords')} />}
        {tab === 'search' && <SearchScreen />}
        {tab === 'library' && <LibraryScreen />}
      </main>

      <FloatingBar tab={tab} onTab={setTab} onOpenPlayer={() => setSheet('player')} />

      <Sheet open={sheet === 'player' && !!track} onClose={close} label="Now playing">
        <NowPlayingContent />
      </Sheet>
      <Sheet open={sheet === 'rechords'} onClose={close} label="cisum Rechords" forceDark background="var(--c-rechords-card)">
        <RechordsContent />
      </Sheet>
    </div>
  );
}

export default function PlayPage() {
  return (
    <PlayerProvider>
      <Player />
    </PlayerProvider>
  );
}
