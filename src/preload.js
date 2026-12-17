'use strict';

const { contextBridge, ipcRenderer, webUtils } = require('electron');

const EVENTS = ['folders-progress', 'account-status', 'mail-changed', 'settings', 'command', 'open-message', 'mailto', 'outbox', 'scheduled-sent', 'update', 'app-badge', 'rules-paused', 'folders-changed', 'auto-replied'];

contextBridge.exposeInMainWorld('barid', {
  call: (method, ...args) => ipcRenderer.invoke('api', method, args),
  saveAttachment: (id, index) => ipcRenderer.invoke('attachment:save', id, index),
  saveAllAttachments: (id, count) => ipcRenderer.invoke('attachments:save-all', id, count),
  exportEml: id => ipcRenderer.invoke('message:export-eml', id),
  previewAttachment: (id, index) => ipcRenderer.invoke('attachment:preview', id, index),
  attachmentData: (id, index) => ipcRenderer.invoke('attachment:data', id, index),
  openWindow: thread => ipcRenderer.invoke('message:window', thread),
  printMessage: (html, subject) => ipcRenderer.invoke('message:print', html, subject),
  savePdf: (html, subject) => ipcRenderer.invoke('message:save-pdf', html, subject),
  exportBackup: () => ipcRenderer.invoke('backup:export'),
  importBackup: () => ipcRenderer.invoke('backup:import'),
  openAttachment: (id, index) => ipcRenderer.invoke('attachment:open', id, index),
  pickFiles: () => ipcRenderer.invoke('files:pick'),
  // a dropped File only has a path when it really came from the person's disk
  dropFile: file => { const p = webUtils.getPathForFile(file); return p ? ipcRenderer.invoke('files:dropped', p) : Promise.resolve(null); },
  openExternal: url => ipcRenderer.invoke('shell:open', url),
  info: () => ipcRenderer.invoke('app:info'),
  takeMailto: () => ipcRenderer.invoke('app:take-mailto'),
  makeDefaultMail: () => ipcRenderer.invoke('app:default-mail'),
  isDefaultMail: () => ipcRenderer.invoke('app:is-default-mail'),
  update: { state: () => ipcRenderer.invoke('update:state'), check: () => ipcRenderer.invoke('update:check'), install: () => ipcRenderer.invoke('update:install') },
  backdrop: { pick: () => ipcRenderer.invoke('backdrop:pick'), get: () => ipcRenderer.invoke('backdrop:get') },
  platform: process.platform,
  // tells the main process the window drew, and sends errors to Barid's log
  ready: () => ipcRenderer.send('renderer:ready'),
  log: (level, message) => ipcRenderer.send('renderer:log', String(level), String(message).slice(0, 4000)),
  showLog: () => ipcRenderer.invoke('app:show-log'),
  apps: {
    catalog: () => ipcRenderer.invoke('apps:catalog'),
    show: (id, bounds) => ipcRenderer.invoke('apps:show', id, bounds),
    hide: id => ipcRenderer.invoke('apps:hide', id),
    reload: id => ipcRenderer.invoke('apps:reload', id),
    home: id => ipcRenderer.invoke('apps:home', id),
    browser: id => ipcRenderer.invoke('apps:browser', id),
    forget: id => ipcRenderer.invoke('apps:forget', id)
  },
  confirm: (message, detail, okLabel) => ipcRenderer.invoke('dialog:confirm', message, detail, okLabel),
  on: (event, cb) => {
    if (!EVENTS.includes(event)) return () => {};
    const fn = (_e, payload) => cb(payload);
    ipcRenderer.on(event, fn);
    return () => ipcRenderer.removeListener(event, fn);
  }
});
