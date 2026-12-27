'use strict';
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { pathToFileURL } = require('url');

test('every theme passes WCAG contrast, light and dark (scripts/contrast-check.js)', async () => {
  const { failures } = await import(pathToFileURL(path.join(__dirname, '../../scripts/contrast-check.js')));
  assert.deepStrictEqual(failures(), []);
});
