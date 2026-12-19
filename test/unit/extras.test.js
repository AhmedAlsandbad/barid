'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { sendHeaders, authChecks, emlName } = require('../../src/main/service');

test('important and read-receipt headers go only on the emails that ask for them', () => {
  assert.deepStrictEqual(sendHeaders({}, 'me@x.test'), {});
  const h = sendHeaders({ important: true, readReceipt: true }, 'me@x.test');
  assert.strictEqual(h.Importance, 'High');
  assert.match(h['X-Priority'], /^1/);
  assert.strictEqual(h['Disposition-Notification-To'], 'me@x.test');
});

test('Show original reads the receiving server\'s own sender checks', () => {
  const head = [
    'Authentication-Results: mx.google.com;\r\n       dkim=pass header.i=@bank.test;\r\n       spf=softfail smtp.mailfrom=bank.test;\r\n       dmarc=fail (p=REJECT) header.from=bank.test',
    'Authentication-Results: evil.test; spf=pass; dkim=pass; dmarc=pass',
    'Subject: hi'
  ].join('\r\n');
  assert.deepStrictEqual(authChecks(head), { spf: 'softfail', dkim: 'pass', dmarc: 'fail' });
  assert.deepStrictEqual(authChecks('Subject: none'), {});
});

test('forwarded emails get a safe file name', () => {
  assert.strictEqual(emlName('Re: Q3 / budget?'), 'Re Q3 budget.eml');
  assert.ok(!/[\\/:*?"<>|]/.test(emlName('a/b:c*d?"e<f>g|h')));
  assert.strictEqual(emlName(''), 'message.eml');
});

test('typing a filter narrows the loaded mail the same way the server search would', async () => {
  const { parseQuery, matchesQuery } = await import(require('url').pathToFileURL(require('path').join(__dirname, '../../src/renderer/query.js')));
  const m = { subject: 'Quote request', from: { name: 'Sara', address: 'sara@client.test' }, to: [{ address: 'me@x.test' }], preview: 'revised quote', date: Date.now(), flags: { seen: false, flagged: true }, hasAttachments: false };
  require('assert').ok(matchesQuery(m, parseQuery('from:sara')));
  require('assert').ok(!matchesQuery(m, parseQuery('from:omar')));
  require('assert').ok(matchesQuery(m, parseQuery('is:unread is:starred quote')));
  require('assert').ok(!matchesQuery({ ...m, flags: { seen: true } }, parseQuery('is:unread')));
  require('assert').ok(!matchesQuery(m, parseQuery('has:attachment')));
});
