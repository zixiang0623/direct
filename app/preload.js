'use strict';
const { contextBridge, ipcRenderer } = require('electron');

// 画面側(index.html)に渡すのは、必要な最小限の機能だけ
contextBridge.exposeInMainWorld('chokutsuDesktop', {
  platform: process.platform,
  caps: () => ipcRenderer.invoke('rd:caps'),
  requestAccess: (kind) => ipcRenderer.invoke('rd:request-access', String(kind)),
  openSettings: (kind) => ipcRenderer.invoke('rd:open-settings', String(kind)),
  listScreens: () => ipcRenderer.invoke('rd:list-screens'),
  pickScreen: (id) => ipcRenderer.invoke('rd:pick-screen', String(id)),
  askControl: () => ipcRenderer.invoke('rd:ask-control'),
  revokeControl: () => ipcRenderer.invoke('rd:revoke'),
  setIndicator: (s) => ipcRenderer.send('rd:indicator', s),
  input: (e) => ipcRenderer.send('rd:input', e),
  onStopRequest: (cb) => ipcRenderer.on('rd:stop-request', () => cb())
});
