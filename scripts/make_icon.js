'use strict';
// Renders src/renderer/logo.svg to build/icon.png (1024 px) with Electron's own Chromium.
// Usage: npm run icon   (on Linux: xvfb-run npx electron --no-sandbox scripts/make_icon.js)
// Then make build/icon.icns from it, for example with Pillow:
//   python3 -c "from PIL import Image; Image.open('build/icon.png').save('build/icon.icns')"
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');

app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 1024, height: 1024, show: false, transparent: true, frame: false, useContentSize: true, webPreferences: { offscreen: true } });
  const svg = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'logo.svg'), 'utf8');
  await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(`<html><body style="margin:0;background:transparent">${svg.replace('<svg ', '<svg width="1024" height="1024" ')}</body></html>`));
  await new Promise(r => setTimeout(r, 500));
  const img = await win.webContents.capturePage({ x: 0, y: 0, width: 1024, height: 1024 });
  const out = path.join(__dirname, '..', 'build');
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, 'icon.png'), img.resize({ width: 1024, height: 1024 }).toPNG());
  console.log('wrote build/icon.png');
  app.quit();
});
