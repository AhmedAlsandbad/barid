'use strict';
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { pathToFileURL } = require('url');

const lum = hex => {
  const c = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255).map(v => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
};
const ratio = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };

test('small sidebar text is easy to read in every theme, light and dark', async () => {
  const { THEMES, palette } = await import(pathToFileURL(path.join(__dirname, '../../src/renderer/themes.js')));
  for (const t of THEMES) for (const dark of [false, true]) {
    const p = palette(t.id, dark);
    const bg = p.sidebar || p.bg;
    const where = `${t.id} ${dark ? 'dark' : 'light'}`;
    assert.ok(ratio(p['sb-muted'], bg) >= 4.5, `${where}: sidebar small text ${ratio(p['sb-muted'], bg).toFixed(2)}:1`);
    assert.ok(ratio(p['sb-faint'], bg) >= 3, `${where}: sidebar icons ${ratio(p['sb-faint'], bg).toFixed(2)}:1`);
    assert.ok(ratio(p.muted, p.bg) >= 4.5, `${where}: list small text ${ratio(p.muted, p.bg).toFixed(2)}:1`);
  }
});
