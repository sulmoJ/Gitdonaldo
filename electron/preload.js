'use strict';

// Runs in the sandboxed renderer before the page. Exposes only the calls the UI needs.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('gitdonaldo', {
  isDesktop: true,
  selectRepo: () => ipcRenderer.invoke('gitdonaldo:select-repo'),
  rememberTabs: (paths, active) => ipcRenderer.send('gitdonaldo:remember-tabs',
    Array.isArray(paths) ? paths.map(String) : [], Number(active) || 0),
  onOpenRepoRequest: (cb) => {
    ipcRenderer.on('gitdonaldo:open-repo-request', () => cb());
  },
  onCloseTabRequest: (cb) => {
    ipcRenderer.on('gitdonaldo:close-tab-request', () => cb());
  },
});
