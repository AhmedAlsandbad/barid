'use strict';
// Keeps Barid up to date from the GitHub releases of this repository.
// Barid isn't signed with a paid Apple certificate, so the usual Electron updater (which needs one)
// can't be used. Instead: find the newest release, download its .zip, check its SHA-256 against the
// digest GitHub publishes, unpack it next to the app and swap the app over when Barid restarts.
const { EventEmitter } = require('events');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, execFile } = require('child_process');

const REPO = 'AhmedAlsandbad/barid';
const API = `https://api.github.com/repos/${REPO}/releases/latest`;
const ALLOWED_DOWNLOAD_HOSTS = /^(github\.com|objects\.githubusercontent\.com|release-assets\.githubusercontent\.com)$/;

/** "build-12" -> 12, anything else -> 0 */
function buildOfTag(tag) {
  const m = /^build-(\d+)$/.exec(String(tag || ''));
  return m ? Number(m[1]) : 0;
}

/** "0.2.12" -> 12 (the release workflow puts the build number in the last part of the version) */
function buildOfVersion(version) {
  const m = /^\d+\.\d+\.(\d+)$/.exec(String(version || ''));
  return m ? Number(m[1]) : 0;
}

/** Pick the Mac .zip from a release and say whether it is newer than the running build. */
function pickUpdate(release, currentVersion) {
  if (!release || release.draft || release.prerelease) return null;
  const build = buildOfTag(release.tag_name);
  if (!build || build <= buildOfVersion(currentVersion)) return null;
  const asset = (release.assets || []).find(a => /^Barid-[\d.]+-mac\.zip$/.test(a.name));
  if (!asset) return null;
  const url = new URL(asset.browser_download_url);
  if (url.protocol !== 'https:' || url.hostname !== 'github.com' || !url.pathname.startsWith(`/${REPO}/releases/download/`)) return null;
  const digest = /^sha256:([0-9a-f]{64})$/i.exec(asset.digest || '');
  return { build, name: asset.name, url: url.href, size: asset.size, sha256: digest ? digest[1].toLowerCase() : null, notes: release.body || '' };
}

/** The .app bundle Barid is running from, or null when not running from a bundle. */
function appBundle(execPath) {
  const m = /^(.*?\.app)\/Contents\/MacOS\/[^/]+$/.exec(execPath);
  return m ? m[1] : null;
}

class Updater extends EventEmitter {
  /**
   * @param {object} o
   * @param {string} o.version  running version (app.getVersion())
   * @param {string} o.execPath process.execPath
   * @param {Function} o.fetch  fetch(url, init) -> Response (Electron's net.fetch)
   * @param {boolean} o.enabled whether this build can update itself (packaged Mac app)
   */
  constructor({ version, execPath, fetch, enabled }) {
    super();
    this.version = version;
    this.execPath = execPath;
    this.fetch = fetch;
    this.enabled = !!enabled;
    this.state = { state: 'idle' };
    this.ready = null; // { dir, app, build }
  }

  _set(state) {
    this.state = state;
    this.emit('state', state);
  }

  /** Look for a newer build; download and prepare it. Returns the state. */
  check({ quiet = true } = {}) {
    if (!this.enabled) return this._set({ state: 'unsupported' }), Promise.resolve(this.state);
    // a check already on its way (a quiet one, or you pressing Check) is shared, so one build is never fetched twice
    if (this._checking) { if (!quiet && this.state.state !== 'downloading') this._set({ state: 'checking' }); return this._checking; }
    this._checking = this._check({ quiet }).finally(() => { this._checking = null; });
    return this._checking;
  }

  async _check({ quiet }) {
    if (this.ready || this.state.state === 'downloading') return this.state;
    if (!quiet) this._set({ state: 'checking' });
    try {
      const res = await this.fetch(API, { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Barid' } });
      if (!res.ok) throw new Error(`GitHub answered ${res.status}`);
      const update = pickUpdate(await res.json(), this.version);
      if (!update) { this._set({ state: 'current' }); return this.state; }
      await this._download(update);
    } catch (err) {
      this._set({ state: 'error', error: String(err && err.message || err) });
    }
    return this.state;
  }

  async _download(update) {
    const bundle = appBundle(this.execPath);
    if (!bundle) throw new Error('Barid is not running from an app bundle');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'barid-update-'));
    const zip = path.join(dir, update.name);
    this._set({ state: 'downloading', build: update.build, progress: 0 });
    const res = await this.fetch(update.url, { headers: { 'User-Agent': 'Barid' }, redirect: 'follow' });
    if (!res.ok) throw new Error(`Download failed (${res.status})`);
    if (res.url && !ALLOWED_DOWNLOAD_HOSTS.test(new URL(res.url).hostname)) throw new Error('Download came from an unexpected place');
    const hash = crypto.createHash('sha256');
    const out = fs.createWriteStream(zip);
    let got = 0;
    const reader = res.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      hash.update(value);
      got += value.length;
      if (!out.write(Buffer.from(value))) await new Promise(r => out.once('drain', r));
      if (update.size) this._set({ state: 'downloading', build: update.build, progress: Math.min(1, got / update.size) });
    }
    await new Promise((resolve, reject) => out.end(err => (err ? reject(err) : resolve())));
    if (update.size && got !== update.size) throw new Error('The download was incomplete');
    if (update.sha256 && hash.digest('hex') !== update.sha256) throw new Error('The download did not match the published checksum');
    await run('/usr/bin/ditto', ['-x', '-k', zip, dir]);
    const app = path.join(dir, 'Barid.app');
    if (!fs.existsSync(path.join(app, 'Contents', 'Info.plist'))) throw new Error('The update did not contain Barid.app');
    await run('/usr/bin/codesign', ['--verify', '--deep', '--strict', app]);
    fs.rmSync(zip, { force: true });
    this.ready = { dir, app, build: update.build, bundle };
    this._set({ state: 'ready', build: update.build });
  }

  /**
   * Swap the new app in and start it once this one has quit.
   * Returns false when the folder Barid lives in can't be written (the caller opens the release page).
   */
  installAndRestart(pid) {
    if (!this.ready) return false;
    const { app, bundle, dir } = this.ready;
    try { fs.accessSync(path.dirname(bundle), fs.constants.W_OK); } catch { return false; }
    const script = [
      'while kill -0 "$1" 2>/dev/null; do sleep 0.3; done',
      'rm -rf "$2.old" && mv "$2" "$2.old" && mv "$3" "$2" || { [ -d "$2.old" ] && [ ! -d "$2" ] && mv "$2.old" "$2"; }',
      'rm -rf "$2.old" "$4"',
      'xattr -dr com.apple.quarantine "$2" 2>/dev/null',
      'open "$2"'
    ].join('\n');
    spawn('/bin/sh', ['-c', script, 'barid-update', String(pid), bundle, app, dir], { detached: true, stdio: 'ignore' }).unref();
    return true;
  }
}

function run(cmd, args) {
  return new Promise((resolve, reject) => execFile(cmd, args, err => (err ? reject(err) : resolve())));
}

module.exports = { Updater, pickUpdate, buildOfTag, buildOfVersion, appBundle, REPO };
