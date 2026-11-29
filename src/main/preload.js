'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('droid', {
  benchmark: () => ipcRenderer.invoke('benchmark:run'),
  state: () => ipcRenderer.invoke('state:get'),
  install: (opts) => ipcRenderer.invoke('install:run', opts),
  emuStatus: () => ipcRenderer.invoke('emu:status'),
  emuStart: () => ipcRenderer.invoke('emu:start'),
  emuStop: () => ipcRenderer.invoke('emu:stop'),
  openWelcome: () => ipcRenderer.invoke('emu:openWelcome'),
  openBrowser: () => ipcRenderer.invoke('emu:openBrowser'),
  apkList: () => ipcRenderer.invoke('apk:list'),
  apkPick: () => ipcRenderer.invoke('apk:pick'),
  apkAddPaths: (p) => ipcRenderer.invoke('apk:addPaths', p),
  apkRemove: (n) => ipcRenderer.invoke('apk:remove', n),
  apkInstallOne: (n) => ipcRenderer.invoke('apk:installOne', n),
  appsList: () => ipcRenderer.invoke('apps:list'),
  appsLaunch: (p) => ipcRenderer.invoke('apps:launch', p),
  appsUninstall: (p) => ipcRenderer.invoke('apps:uninstall', p),
  clientApkPath: () => ipcRenderer.invoke('client:apkPath'),
  clientInstall: (p) => ipcRenderer.invoke('client:install', p),
  openPath: (p) => ipcRenderer.invoke('shell:openPath', p),
  logsTail: (n) => ipcRenderer.invoke('logs:tail', n),
  onLog: (cb) => ipcRenderer.on('log', (e, d) => cb(d)),
  onProgress: (cb) => ipcRenderer.on('progress', (e, d) => cb(d)),
});
