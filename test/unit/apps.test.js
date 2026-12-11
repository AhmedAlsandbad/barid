'use strict';
const test = require('node:test');
const assert = require('node:assert');
const apps = require('../../src/main/apps');

test('an app only keeps its own sites; anything else goes to the browser', () => {
  const wa = apps.byId('whatsapp');
  assert.ok(apps.belongs(wa, 'https://web.whatsapp.com/'));
  assert.ok(!apps.belongs(wa, 'https://evilwhatsapp.com/'), 'a look-alike domain');
  assert.ok(!apps.belongs(wa, 'http://web.whatsapp.com/'), 'not over plain http');
  assert.ok(!apps.belongs(wa, 'https://example.com/?u=whatsapp.com'));
  assert.ok(!apps.belongs(wa, 'javascript:alert(1)'));
});

test('unread counts are read from the page title', () => {
  assert.equal(apps.countFromTitle('(12) WhatsApp'), 12);
  assert.equal(apps.countFromTitle('Slack | 3 new items'), 3);
  assert.equal(apps.countFromTitle('Google Calendar - Week of 7 December'), 0);
});

test('the user agent drops Electron and Barid', () => {
  const ua = 'Mozilla/5.0 (Macintosh) AppleWebKit/537.36 (KHTML, like Gecko) barid/0.2.0 Chrome/140.0.0.0 Electron/45.7.0 Safari/537.36';
  assert.equal(apps.cleanAgent(ua), 'Mozilla/5.0 (Macintosh) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36');
});
