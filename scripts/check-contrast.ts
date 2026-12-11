/**
 * WCAG 2.1 contrast check for the colour pairs the player actually uses, in both schemes.
 * Reads src/styles/tokens.css (the only file with colour values), resolves `light-dark()`,
 * composites translucent colours over what they sit on, and exits 1 if a pair is under its minimum.
 *
 *   bun run check:contrast
 */
import { readFileSync } from 'node:fs';

type RGBA = [number, number, number, number];
const css = readFileSync(new URL('../src/styles/tokens.css', import.meta.url), 'utf8');

function parseColor(text: string): RGBA {
  const t = text.trim();
  if (t.startsWith('#')) {
    const h = t.length === 4 ? [...t.slice(1)].map((c) => c + c).join('') : t.slice(1);
    return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)).concat(1) as RGBA;
  }
  const m = t.match(/^rgb\(\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)(?:\s*\/\s*([\d.]+))?\s*\)$/);
  if (!m) throw new Error(`Unsupported colour: ${t}`);
  return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])];
}

// token name -> [light, dark]
const tokens = new Map<string, [RGBA, RGBA]>();
for (const [, name, value] of css.matchAll(/--c-([a-z0-9-]+):\s*([^;]+);/g)) {
  const ld = value.match(/^light-dark\(([\s\S]+)\)$/);
  if (ld) {
    const [light, dark] = ld[1].split(/,(?![^(]*\))/);
    tokens.set(name, [parseColor(light), parseColor(dark)]);
  } else if (/^(#|rgb\()/.test(value.trim())) {
    const c = parseColor(value);
    tokens.set(name, [c, c]);
  }
}

const over = (top: RGBA, base: RGBA): RGBA => {
  const a = top[3];
  return [0, 1, 2].map((i) => top[i] * a + base[i] * (1 - a)).concat(1) as RGBA;
};
const luminance = ([r, g, b]: RGBA) => {
  const lin = (v: number) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
};
const ratio = (a: RGBA, b: RGBA) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

/** [foreground, background layers bottom->top, minimum ratio, what it is] */
const pairs: [string, string[], number, string][] = [
  ['text', ['bg'], 4.5, 'body text on page'],
  ['text', ['surface'], 4.5, 'body text on surface'],
  ['text', ['elevated'], 4.5, 'body text on elevated'],
  ['text-2', ['bg'], 4.5, 'secondary text on page'],
  ['text-2', ['surface'], 4.5, 'secondary text on surface'],
  ['text-2', ['bg', 'fill-subtle'], 4.5, 'secondary text on shelf message / hover fill'],
  ['text-2', ['bg', 'fill-strong'], 4.5, 'provider chip'],
  ['text-3', ['bg'], 4.5, 'durations, placeholders on page'],
  ['text-3', ['bg', 'fill-subtle'], 4.5, 'tertiary text on hover fill'],
  ['text-3', ['surface'], 4.5, 'tertiary text on surface'],
  ['link', ['bg'], 4.5, 'active track title / link'],
  ['danger', ['bg'], 4.5, 'error text'],
  ['on-accent', ['accent'], 4.5, 'label on brand button'],
  ['text', ['bg', 'glass-fill'], 4.5, 'text on glass over page'],
  ['text-2', ['bg', 'glass-fill'], 4.5, 'secondary text on glass over page'],
  ['focus', ['bg'], 3, 'focus ring on page'],
  ['focus', ['bg', 'glass-fill'], 3, 'focus ring on glass'],
  ['text', ['bg', 'fill-strong'], 4.5, 'icon on active tab'],
  ['rechords-gold', ['rechords-card'], 4.5, 'Rechords gold on card'],
  ['rechords-text-2', ['rechords-card'], 4.5, 'Rechords secondary on card'],
  ['rechords-text', ['rechords-card'], 4.5, 'Rechords text on card'],
];

let failed = 0;
for (const [scheme, index] of [['light', 0], ['dark', 1]] as const) {
  for (const [fg, layers, min, label] of pairs) {
    const get = (n: string) => {
      const t = tokens.get(n);
      if (!t) throw new Error(`Missing token --c-${n}`);
      return t[index];
    };
    const bg = layers.map(get).reduce((base, layer) => over(layer, base));
    const text = over(get(fg), bg);
    const r = ratio(text, bg);
    const ok = r >= min;
    if (!ok) failed++;
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${scheme.padEnd(5)} ${r.toFixed(2).padStart(5)} (min ${min})  ${label}`);
  }
}
console.log(failed ? `\n${failed} pair(s) below minimum` : '\nall pairs pass');
process.exit(failed ? 1 : 0);
