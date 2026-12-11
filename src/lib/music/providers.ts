/**
 * Providers the ProviderSDK wasm bridge can return. The ids are the SDK's own (`track.id.provider`);
 * the first four are registered in the shipped wasm build, the rest once the registry patch in
 * docs/providers is built. Unknown ids still render, using the raw id.
 */
const PROVIDER_LABELS: Record<string, string> = {
  QQMUSIC: 'QQ Music',
  KUWO: 'Kuwo',
  TIDAL: 'Tidal',
  QOBUZ: 'Qobuz',
  YOUTUBE: 'YouTube',
  DEEZER: 'Deezer',
  SOUNDCLOUD: 'SoundCloud',
  BILIBILI: 'Bilibili',
};

export function providerLabel(id: string): string {
  return PROVIDER_LABELS[id.toUpperCase()] ?? id;
}
