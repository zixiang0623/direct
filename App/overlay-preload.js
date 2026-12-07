'use strict';
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('overlay', {
  onState: (cb) => ipcRenderer.on('overlay:state', (_e, s) => cb(s)),
  stop: () => ipcRenderer.send('overlay:stop')
});
