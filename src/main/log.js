'use strict';
// A small log file so a problem on someone's Mac can be read afterwards
// (Help > Show Barid's Log). Kept under 1 MB; the previous file is kept as .old.

const fs = require('fs');
const path = require('path');

let file = null;

function init(dir) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    file = path.join(dir, 'barid.log');
    if (fs.existsSync(file) && fs.statSync(file).size > 1024 * 1024) fs.renameSync(file, file + '.old');
  } catch { file = null; }
  return file;
}

function write(level, ...parts) {
  const text = parts.map(p => (p instanceof Error ? (p.stack || p.message) : typeof p === 'string' ? p : safeJson(p))).join(' ');
  const line = `${new Date().toISOString()} ${level.toUpperCase()} ${text}\n`;
  if (process.env.BARID_LOG_STDERR) process.stderr.write(line);
  if (!file) return;
  try { fs.appendFileSync(file, line); } catch { /* disk full or read-only: never let logging break the app */ }
}

function safeJson(v) {
  try { return JSON.stringify(v); } catch { return String(v); }
}

module.exports = { init, write, file: () => file };
