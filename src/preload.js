'use strict';

const { contextBridge, ipcRenderer, webUtils } = require('electron');

const EVENTS = ['account-status', 'mail-changed', 'settings', 'command', 'open-message', 'mailto', 'outbox', 'scheduled-sent', 'update'];

contextBridge.exposeInMainWorld('barid', {
  call: (method, ...args) => ipcRenderer.invoke('api', method, args),
  saveAttachment: (id, index) => ipcRenderer.invoke('attachment:save', id, index),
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
  confirm: (message, detail, okLabel) => ipcRenderer.invoke('dialog:confirm', message, detail, okLabel),
  on: (event, cb) => {
    if (!EVENTS.includes(event)) return () => {};
    const fn = (_e, payload) => cb(payload);
    ipcRenderer.on(event, fn);
    return () => ipcRenderer.removeListener(event, fn);
  }
});
