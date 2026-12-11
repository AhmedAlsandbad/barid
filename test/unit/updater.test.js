'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { pickUpdate, buildOfTag, buildOfVersion, appBundle, Updater } = require('../../src/main/updater');

const asset = (name, extra = {}) => ({ name, size: 10, browser_download_url: `https://github.com/AhmedAlsandbad/barid/releases/download/build-7/${name}`, digest: 'sha256:' + 'a'.repeat(64), ...extra });

test('build numbers come from tags and versions', () => {
  assert.strictEqual(buildOfTag('build-12'), 12);
  assert.strictEqual(buildOfTag('v1.0'), 0);
  assert.strictEqual(buildOfVersion('0.2.12'), 12);
  assert.strictEqual(buildOfVersion('0.1.0'), 0);
});

test('only a newer build with a Mac zip from this repository is picked', () => {
  const rel = { tag_name: 'build-7', assets: [asset('Barid-0.2.7-mac.dmg'), asset('Barid-0.2.7-mac.zip')] };
  const up = pickUpdate(rel, '0.2.5');
  assert.strictEqual(up.build, 7);
  assert.strictEqual(up.name, 'Barid-0.2.7-mac.zip');
  assert.strictEqual(up.sha256, 'a'.repeat(64));
  assert.strictEqual(pickUpdate(rel, '0.2.7'), null, 'same build is not an update');
  assert.strictEqual(pickUpdate(rel, '0.2.9'), null, 'older build is not an update');
  assert.strictEqual(pickUpdate({ ...rel, prerelease: true }, '0.2.1'), null);
  const elsewhere = { tag_name: 'build-7', assets: [asset('Barid-0.2.7-mac.zip', { browser_download_url: 'https://evil.example/Barid-0.2.7-mac.zip' })] };
  assert.strictEqual(pickUpdate(elsewhere, '0.2.1'), null, 'downloads only from this repository');
  const otherRepo = { tag_name: 'build-7', assets: [asset('Barid-0.2.7-mac.zip', { browser_download_url: 'https://github.com/someone/else/releases/download/build-7/Barid-0.2.7-mac.zip' })] };
  assert.strictEqual(pickUpdate(otherRepo, '0.2.1'), null);
});

test('the app bundle is found from the running executable', () => {
  assert.strictEqual(appBundle('/Applications/Barid.app/Contents/MacOS/Barid'), '/Applications/Barid.app');
  assert.strictEqual(appBundle('/usr/bin/node'), null);
});

test('a development build never tries to update itself', async () => {
  const u = new Updater({ version: '0.2.0', execPath: '/usr/bin/electron', fetch: () => { throw new Error('should not fetch'); }, enabled: false });
  assert.strictEqual((await u.check()).state, 'unsupported');
});

test('no newer release means up to date', async () => {
  const fetch = async () => ({ ok: true, json: async () => ({ tag_name: 'build-3', assets: [asset('Barid-0.2.3-mac.zip')] }) });
  const u = new Updater({ version: '0.2.3', execPath: '/Applications/Barid.app/Contents/MacOS/Barid', fetch, enabled: true });
  assert.strictEqual((await u.check()).state, 'current');
});
