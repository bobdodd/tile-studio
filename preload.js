'use strict';

const { contextBridge, ipcRenderer } = require('electron');

// A narrow, explicit bridge — the renderer gets exactly these calls, nothing
// else. No Node, no fs, no broad ipcRenderer surface.
contextBridge.exposeInMainWorld('tileStudio', {
  getRegions: () => ipcRenderer.invoke('regions:get'),
  setActiveRegion: (regionId) => ipcRenderer.invoke('regions:setActive', { regionId }),
  saveSsh: (ssh) => ipcRenderer.invoke('config:saveSsh', ssh),

  listTiles: (regionId) => ipcRenderer.invoke('tiles:list', { regionId }),

  startGenerate: (regionId) => ipcRenderer.invoke('generate:start', { regionId }),
  startPublish: (regionId, dryRun) => ipcRenderer.invoke('publish:start', { regionId, dryRun }),
  cancelTask: () => ipcRenderer.invoke('task:cancel'),

  onLog: (handler) => {
    const listener = (_e, payload) => handler(payload);
    ipcRenderer.on('log', listener);
    return () => ipcRenderer.removeListener('log', listener);
  },
  onTaskDone: (handler) => {
    const listener = (_e, payload) => handler(payload);
    ipcRenderer.on('task:done', listener);
    return () => ipcRenderer.removeListener('task:done', listener);
  },
});
