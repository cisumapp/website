'use client';

import { useEffect, useRef } from 'react';
import { AnimatePresence, motion, useDragControls, useReducedMotion } from 'framer-motion';
import { ChevronDown } from 'lucide-react';

type SheetProps = {
  open: boolean;
  onClose: () => void;
  label: string;
  children: React.ReactNode;
  /** Content on a dark card (Rechords): resolve every token in dark inside the sheet. */
  forceDark?: boolean;
  background?: string;
};

const DISMISS_DISTANCE = 140; // px dragged down
const DISMISS_VELOCITY = 500; // px/s flick

/**
 * Bottom sheet. Drag the header: the sheet follows the finger 1:1, and on release a spring either
 * carries it away (past the distance or with a flick) or settles it back. Both the entrance and the
 * release are springs on the same value, so grabbing it mid-flight just takes over from where it is.
 */
export function Sheet({ open, onClose, label, children, forceDark, background }: SheetProps) {
  const reduce = useReducedMotion();
  const controls = useDragControls();
  const closeRef = useRef<HTMLButtonElement>(null);
  const spring = reduce ? { duration: 0 } : { type: 'spring' as const, stiffness: 420, damping: 40, mass: 1 };

  useEffect(() => {
    if (!open) return;
    const previouslyFocused = document.activeElement as HTMLElement | null;
    closeRef.current?.focus();
    const onKey = (event: KeyboardEvent) => event.key === 'Escape' && onClose();
    document.addEventListener('keydown', onKey);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = overflow;
      previouslyFocused?.focus?.();
    };
  }, [open, onClose]);

  return (
    <AnimatePresence>
      {open && (
        <>
          <motion.div
            key="scrim"
            className="sheet-scrim"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: reduce ? 0 : 0.2 }}
            onClick={onClose}
          />
          <motion.div
            key="sheet"
            role="dialog"
            aria-modal="true"
            aria-label={label}
            className="glass fixed inset-x-0 bottom-0 z-[61] mx-auto flex w-full max-w-[560px] flex-col overflow-hidden rounded-t-[32px] text-ink"
            data-theme={forceDark ? 'dark' : undefined}
            style={{ height: 'min(calc(100dvh - 12px), 860px)', touchAction: 'pan-y', background }}
            initial={{ y: '100%' }}
            animate={{ y: 0 }}
            exit={{ y: '100%' }}
            transition={spring}
            drag="y"
            dragListener={false}
            dragControls={controls}
            dragConstraints={{ top: 0, bottom: 0 }}
            dragElastic={{ top: 0, bottom: 1 }}
            dragMomentum={false}
            dragTransition={{ bounceStiffness: 420, bounceDamping: 40 }}
            onDragEnd={(_, info) => {
              if (info.offset.y > DISMISS_DISTANCE || info.velocity.y > DISMISS_VELOCITY) onClose();
            }}
          >
            <div className="flex shrink-0 items-center justify-between px-4 pb-1 pt-3" onPointerDown={(e) => controls.start(e)} style={{ touchAction: 'none' }}>
              <span className="w-10" />
              <span className="h-1.5 w-10 rounded-full bg-fill-strong" aria-hidden />
              <button
                ref={closeRef}
                type="button"
                onClick={onClose}
                onPointerDown={(e) => e.stopPropagation()}
                aria-label="Close"
                className="focus-ring pressable flex size-10 items-center justify-center rounded-full bg-fill text-ink hover:bg-fill-strong"
              >
                <ChevronDown className="size-5" />
              </button>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">{children}</div>
          </motion.div>
        </>
      )}
    </AnimatePresence>
  );
}
