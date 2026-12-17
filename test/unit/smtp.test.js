'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { inlineDataUrls } = require('../../src/main/smtp');

test('pasted pictures and signature logos travel inside the email', () => {
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAEklEQVR4nGP4z8DwHwyhJBgYADm3B/m1yHUuAAAAAElFTkSuQmCC';
  const out = inlineDataUrls({ html: `<p>Hi</p><img src="data:image/png;base64,${png}"><img src='data:image/jpeg;base64,${png}'>`, attachments: [{ filename: 'a.pdf' }] });
  assert.ok(!/data:image/.test(out.html), 'no data: pictures left');
  assert.strictEqual((out.html.match(/cid:/g) || []).length, 2);
  assert.strictEqual(out.attachments.length, 3, 'the file you attached stays');
  assert.strictEqual(out.attachments[1].contentType, 'image/png');
  assert.strictEqual(out.attachments[2].filename, 'picture-2.jpg');
  assert.ok(Buffer.isBuffer(out.attachments[1].content));
  const plain = { html: '<p>No pictures</p>' };
  assert.strictEqual(inlineDataUrls(plain), plain);
});
