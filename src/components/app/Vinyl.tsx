'use client';

import { useEffect, useState } from 'react';
import { motion, useAnimationFrame, useMotionValue, useReducedMotion, useSpring } from 'framer-motion';

const ART_COUNT = 6;

/** Stable 1..6 from the title, so a track keeps its placeholder colour. */
function artIndex(seed: string) {
  let hash = 0;
  for (let i = 0; i < seed.length; i++) hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  return (hash % ART_COUNT) + 1;
}

/** Square cover art, or a token-coloured placeholder when there is none or it fails to load. */
export function Cover({ src, seed, className = '' }: { src?: string; seed: string; className?: string }) {
  const [failed, setFailed] = useState(false);
  // A different track reusing this element gets a fresh chance at its artwork.
  const [lastSrc, setLastSrc] = useState(src);
  if (src !== lastSrc) {
    setLastSrc(src);
    setFailed(false);
  }

  return (
    <div
      className={`relative size-full overflow-hidden ${className}`}
      style={{ backgroundColor: `var(--c-art-${artIndex(seed)})` }}
      aria-hidden
    >
      {src && !failed && (
        // Provider CDNs differ per source and some reject hotlinking with a referrer, so this
        // bypasses next/image (which needs an allow-list) and sends none.
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={src}
          alt=""
          referrerPolicy="no-referrer"
          decoding="async"
          draggable={false}
          className="size-full object-cover"
          onError={() => setFailed(true)}
        />
      )}
    </div>
  );
}

function Label({ cover, seed }: { cover?: string; seed: string }) {
  return (
    <div className="vinyl__label" style={{ backgroundColor: `var(--c-art-${artIndex(seed)})` }}>
      {cover && (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={cover} alt="" referrerPolicy="no-referrer" draggable={false} className="size-full rounded-full object-cover" />
      )}
    </div>
  );
}

/** A record that does not move. CSS only, so shelves of them cost nothing. */
export function VinylStatic({ cover, seed, className = '' }: { cover?: string; seed: string; className?: string }) {
  return (
    <div className={`vinyl ${className}`} aria-hidden>
      <div className="vinyl__disc">
        <Label cover={cover} seed={seed} />
        <div className="vinyl__hole" />
      </div>
      <div className="vinyl__sheen" />
    </div>
  );
}

/**
 * A record that turns at 33⅓ rpm while `spinning`. The angular speed is a spring, so it spins
 * up and winds down instead of snapping, and a quick play/pause/play carries on from the speed
 * it had. Reduced motion: it holds still.
 */
export function VinylSpinning({ cover, seed, spinning, className = '' }: { cover?: string; seed: string; spinning: boolean; className?: string }) {
  const reduce = useReducedMotion();
  const rotate = useMotionValue(0);
  const speed = useSpring(0, { stiffness: 30, damping: 12 }); // degrees per second; overdamped, never reverses

  useEffect(() => {
    speed.set(spinning && !reduce ? 200 : 0);
  }, [spinning, reduce, speed]);

  useAnimationFrame((_, delta) => {
    const v = speed.get();
    if (v > 0.5) rotate.set((rotate.get() + (v * delta) / 1000) % 360);
  });

  return (
    <div className={`vinyl ${className}`} aria-hidden>
      <motion.div className="vinyl__disc" style={{ rotate }}>
        <Label cover={cover} seed={seed} />
        <div className="vinyl__hole" />
      </motion.div>
      <div className="vinyl__sheen" />
    </div>
  );
}
