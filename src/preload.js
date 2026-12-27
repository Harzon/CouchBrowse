'use strict';
const { contextBridge, ipcRenderer } = require('electron');
// Loaded only in the toolbar and settings pages, never in web tabs.
contextBridge.exposeInMainWorld('shield', {
  command: (name, arg) => ipcRenderer.send('command', name, arg),
  onState: fn => ipcRenderer.on('state', (_e, state) => fn(state)),
  onPadFocus: fn => ipcRenderer.on('pad-focus', (_e, id) => fn(id)),
  onFocusAddress: fn => ipcRenderer.on('focus-address', () => fn()),
  settings: (action, payload) => ipcRenderer.invoke('settings', action, payload),
  // Fixed channels, no arguments. Only the settings window is accepted by the main process.
  google: Object.freeze({
    status: () => ipcRenderer.invoke('google:status'),
    signIn: () => ipcRenderer.invoke('google:sign-in'),
    cancel: () => ipcRenderer.invoke('google:cancel'),
    signOut: () => ipcRenderer.invoke('google:sign-out')
  })
});
