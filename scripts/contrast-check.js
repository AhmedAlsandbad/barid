// WCAG contrast gate for every theme, light and dark (design spec Wave 1).
// Run: node scripts/contrast-check.js   (also enforced by test/unit/contrast.test.js)
// Small text must reach 4.5:1; large/UI glyphs 3:1. Alpha surfaces
// (accent-soft, sb-active) are composited over their real background first.
import { THEMES, palette } from '../src/renderer/themes.js';

const rgb = hex => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
const lum = hex => {
  const c = rgb(hex).map(v => v / 255).map(v => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
};
export const ratio = (a, b) => {
  const x = lum(a), y = lum(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
};
/** Composite an rgba() colour over a #rrggbb background, returning #rrggbb. */
export function over(rgba, bgHex) {
  const m = /rgba\((\d+),(\d+),(\d+),([\d.]+)\)/.exec(rgba.replace(/\s/g, ''));
  if (!m) return rgba;
  const bg = rgb(bgHex), a = Number(m[4]);
  return '#' + [1, 2, 3].map(i => Math.round(Number(m[i]) * a + bg[i - 1] * (1 - a)).toString(16).padStart(2, '0')).join('');
}

/** [label, foreground, background, minimum] for one palette. */
export function pairs(p) {
  const sidebar = p.sidebar || p.bg;
  return [
    ['text on bg', p.text, p.bg, 4.5],
    ['muted on bg', p.muted, p.bg, 4.5],
    ['faint on bg', p.faint, p.bg, 4.5],
    ['faint on panel', p.faint, p.panel, 4.5],
    ['sb-text on sidebar', p['sb-text'], sidebar, 4.5],
    ['sb-muted on sidebar', p['sb-muted'], sidebar, 4.5],
    ['sb-faint on sidebar', p['sb-faint'], sidebar, 4.5],
    ['sb-active-text on sb-active', p['sb-active-text'], over(p['sb-active'], sidebar), 4.5],
    ['on-accent on accent', p['on-accent'], p.accent, 4.5],
    ['on-accent on accent-strong', p['on-accent'], p['accent-strong'], 4.5],
    ['accent-strong on bg', p['accent-strong'], p.bg, 4.5],
    ['accent-strong on accent-soft', p['accent-strong'], over(p['accent-soft'], p.bg), 4.5],
    ['danger on bg', p.danger, p.bg, 4.5],
    ['ok on bg', p.ok, p.bg, 4.5],
    ['star glyph on bg', p.star, p.bg, 3]
  ];
}

export function failures() {
  const out = [];
  for (const t of THEMES) for (const dark of [false, true]) {
    for (const [label, fg, bg, min] of pairs(palette(t.id, dark))) {
      const r = ratio(fg, bg);
      if (r < min) out.push(`${t.id} ${dark ? 'dark' : 'light'}: ${label} ${r.toFixed(2)}:1 (needs ${min}:1)`);
    }
  }
  return out;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const bad = failures();
  if (bad.length) { console.error(bad.join('\n')); process.exit(1); }
  console.log(`contrast ok: ${THEMES.length} themes × light/dark, all pairs pass`);
}
