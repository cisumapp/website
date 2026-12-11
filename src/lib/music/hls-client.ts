import type Hls from 'hls.js';

/** The one hls.js instance bound to the player's <audio>; replaced (and destroyed) on every new source. */
let active: Hls | null = null;

export function releaseSource() {
  active?.destroy();
  active = null;
}

/**
 * Points the audio element at a resolved stream. A plain URL goes straight to `src`. An HLS playlist
 * plays natively where the browser can (Safari), otherwise through hls.js, which is loaded only then.
 * A fatal hls.js error is surfaced as the element's own `error` event so the player has one path for failures.
 */
export async function loadSource(audio: HTMLAudioElement, url: string, format?: 'hls', signal?: AbortSignal): Promise<void> {
  releaseSource();

  if (format !== 'hls' || audio.canPlayType('application/vnd.apple.mpegurl')) {
    audio.src = url;
    return;
  }

  const { default: HlsLib } = await import('hls.js');
  if (signal?.aborted) return;
  if (!HlsLib.isSupported()) {
    audio.src = url;
    return;
  }

  const hls = new HlsLib({ enableWorker: true, startFragPrefetch: true });
  active = hls;
  hls.on(HlsLib.Events.ERROR, (_event, data) => {
    if (data.fatal && active === hls) audio.dispatchEvent(new Event('error'));
  });
  hls.loadSource(url);
  hls.attachMedia(audio);
}
