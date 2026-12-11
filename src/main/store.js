'use strict';

const fs = require('fs');
const path = require('path');

/** Small JSON file store with atomic writes and debounced saving. */
class JsonStore {
  constructor(file, defaults = {}) {
    this.file = file;
    this.defaults = defaults;
    this.data = this._load();
    this._timer = null;
  }
  _load() {
    try {
      const raw = fs.readFileSync(this.file, 'utf8');
      return { ...structuredClone(this.defaults), ...JSON.parse(raw) };
    } catch {
      return structuredClone(this.defaults);
    }
  }
  get(key) { return this.data[key]; }
  set(key, value) { this.data[key] = value; this.save(); }
  save() {
    clearTimeout(this._timer);
    this._timer = setTimeout(() => this.flush(), 250);
  }
  flush() {
    clearTimeout(this._timer);
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.data), { mode: 0o600 });
    fs.renameSync(tmp, this.file);
  }
}

/**
 * Secrets (passwords, OAuth tokens). Encrypted with Electron safeStorage, whose key lives in
 * the macOS Keychain. `crypto` is injected so tests can run without Electron.
 */
class SecretStore {
  constructor(file, crypto) {
    this.store = new JsonStore(file, { items: {} });
    this.crypto = crypto;
  }
  set(id, secret) {
    const items = this.store.get('items');
    if (secret == null) delete items[id];
    else items[id] = this.crypto.encrypt(JSON.stringify(secret));
    this.store.set('items', items);
    this.store.flush();
  }
  get(id) {
    const v = this.store.get('items')[id];
    if (!v) return null;
    try { return JSON.parse(this.crypto.decrypt(v)); } catch { return null; }
  }
}

module.exports = { JsonStore, SecretStore };
