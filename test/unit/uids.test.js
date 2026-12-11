'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { compactUids } = require('../../src/main/account');

test('uid lists are sent as short ranges', () => {
  assert.strictEqual(compactUids([7, 1, 2, 3, 9, 10]), '1:3,7,9:10');
  assert.strictEqual(compactUids([5]), '5');
});
