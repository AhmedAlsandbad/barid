'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

// every icon('name') in the window must exist, or it shows as an empty gap
test('every icon the window asks for is drawn', () => {
  const dir = path.join(__dirname, '../../src/renderer');
  const util = fs.readFileSync(path.join(dir, 'util.js'), 'utf8');
  const start = util.indexOf('const ICONS = {');
  const block = util.slice(start, util.indexOf('\n};', start));
  const have = new Set([...block.matchAll(/^\s{2}([A-Za-z0-9_]+):/gm)].map(m => m[1]));
  const missing = [];
  for (const f of fs.readdirSync(dir).filter(n => n.endsWith('.js'))) {
    const src = fs.readFileSync(path.join(dir, f), 'utf8');
    // the first quoted name(s) in icon(...) are icon names; a second argument is a class
    for (const m of src.matchAll(/\bicon\(\s*([^,()]+?)\s*(?:,|\))/g)) {
      for (const q of m[1].replace(/[!=]==?\s*'[^']*'/g, '').matchAll(/'([A-Za-z0-9_]+)'/g)) if (!have.has(q[1])) missing.push(`${q[1]} (${f})`);
    }
    for (const m of src.matchAll(/\bicon: '([A-Za-z0-9_]+)'/g)) if (!have.has(m[1])) missing.push(`${m[1]} (${f})`);
  }
  assert.deepStrictEqual(missing, []);
});
