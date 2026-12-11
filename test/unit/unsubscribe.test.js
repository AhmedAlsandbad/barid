'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { unsubscribeInfo, parseMailto } = require('../../src/main/unsubscribe');

test('one-click unsubscribe is recognised', () => {
  const info = unsubscribeInfo([
    { key: 'list-unsubscribe', line: 'List-Unsubscribe: <mailto:leave@news.test?subject=stop>,\r\n <https://news.test/u/123>' },
    { key: 'list-unsubscribe-post', line: 'List-Unsubscribe-Post: List-Unsubscribe=One-Click' }
  ]);
  assert.deepStrictEqual(info, { http: 'https://news.test/u/123', mailto: 'mailto:leave@news.test?subject=stop', oneClick: true });
});

test('plain http links are never used, and no header means no button', () => {
  assert.strictEqual(unsubscribeInfo([{ key: 'list-unsubscribe', line: 'List-Unsubscribe: <http://news.test/u>' }]), null);
  assert.strictEqual(unsubscribeInfo([{ key: 'subject', line: 'Subject: hi' }]), null);
  const info = unsubscribeInfo([{ key: 'list-unsubscribe', line: 'List-Unsubscribe: <https://news.test/u>' }]);
  assert.strictEqual(info.oneClick, false);
});

test('mailto unsubscribe addresses are read', () => {
  assert.deepStrictEqual(parseMailto('mailto:Leave@News.test?subject=stop'), { address: 'leave@news.test', subject: 'stop', body: 'unsubscribe' });
});
