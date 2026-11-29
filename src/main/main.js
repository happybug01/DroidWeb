'use strict';
// DroidWeb — processus principal Electron.
// Mode CLI : DroidWeb --benchmark  (imprime le diagnostic JSON et quitte, sans fenêtre)
const { app, BrowserWindow, ipcMain, shell, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const QRCode = require('qrcode');
const { P, ensureDirs, loadState } = require('./paths');
const { runBenchmark } = require('./benchmark');
const { recommend, verdict } = require('./recommend');
const installer = require('./installer');
const emu = require('./emulatorControl');
const apks = require('./apkManager');

// ---- Mode CLI (tests sans GUI) ----
if (process.argv.includes('--benchmark')) {
  (async () => {
    const bench = await runBenchmark();
    const recs = recommend(bench);
    console.log(JSON.stringify({ benchmark: bench, verdict: verdict(bench, recs), recommandations: recs }, null, 2));
    process.exit(0);
  })();
  return;
}

ensureDirs();
let win = null;

function send(channel, payload) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}
const log = (msg) => send('log', { ts: new Date().toISOString(), msg });
const progress = (pct, msg) => send('progress', { pct, msg });

function createWindow() {
  win = new BrowserWindow({
    width: 1240,
    height: 800,
    minWidth: 980,
    minHeight: 640,
    title: 'DroidWeb',
    backgroundColor: '#0a0e1a',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
}

app.whenReady().then(() => {
  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });

// ---------- IPC ----------
ipcMain.handle('benchmark:run', async () => {
  const bench = await runBenchmark();
  const recs = recommend(bench);
  return { benchmark: bench, recommandations: recs, verdict: verdict(bench, recs) };
});

ipcMain.handle('state:get', async () => ({ ...loadState(), ...(await emu.status()) }));

ipcMain.handle('install:run', async (ev, opts) => {
  log('=== Installation de DroidWeb ===');
  progress(0, 'Préparation ...');
  const res = await installer.install({
    api: opts.api,
    imageType: opts.imageType,
    imageArch: opts.imageArch,
    ramMB: opts.ramMB,
    log,
    progress,
  });
  // Alternatives préinstallées (Aurora Store / F-Droid) si demandé
  for (const alt of opts.alternatives || []) {
    try {
      const f = await installer.fetchAlternative(alt, log);
      log(`✔ ${path.basename(f)} téléchargé — il sera installé au démarrage d'Android`);
    } catch (e) { log('⚠ ' + e.message); }
  }
  progress(100, 'Terminé');
  return res;
});

ipcMain.handle('emu:status', () => emu.status());
ipcMain.handle('emu:start', async () => { log('=== Démarrage ==='); const s = await emu.startEmulator(log); await emu.startServer(log); return s; });
ipcMain.handle('emu:stop', async () => { await emu.stopAll(log); return emu.status(); });
ipcMain.handle('emu:openWelcome', async () => {
  const info = await emu.openWelcome(log);
  const qrData = await QRCode.toDataURL(info.url, { margin: 1, width: 260 });
  shell.openPath(P.welcome).catch(() => {});
  return { ...info, qrData };
});
ipcMain.handle('emu:openBrowser', async () => {
  const ip = emu.lanIP();
  shell.openExternal(`http://${ip || 'localhost'}:${P.port}`);
});

ipcMain.handle('apk:list', () => apks.listLocalApks());
ipcMain.handle('apk:pick', async () => {
  const r = await dialog.showOpenDialog(win, { title: 'Choisir des APK', filters: [{ name: 'Applications Android', extensions: ['apk'] }], properties: ['openFile', 'multiSelections'] });
  if (r.canceled) return [];
  const out = [];
  for (const f of r.filePaths) out.push(await apks.addApk(f));
  return out;
});
ipcMain.handle('apk:addPaths', (ev, paths) => Promise.all(paths.map((p) => apks.addApk(p))));
ipcMain.handle('apk:remove', (ev, name) => apks.removeLocalApk(name));
ipcMain.handle('apk:installOne', async (ev, name) => {
  const out = await emu.adb(['install', '-r', path.join(P.apks, name)]);
  return /Success/.test(out);
});
ipcMain.handle('apps:list', () => apks.listInstalledApps());
ipcMain.handle('apps:launch', (ev, pkg) => apks.launchApp(pkg));
ipcMain.handle('apps:uninstall', (ev, pkg) => apks.uninstallApp(pkg));

ipcMain.handle('client:apkPath', () => {
  // APK client embarqué dans l'app (extraResources) ou à côté des sources en dev
  const prod = path.join(process.resourcesPath, 'DroidWeb-Client.apk');
  const dev = path.join(__dirname, '..', '..', 'assets', 'client', 'DroidWeb-Client.apk');
  return fs.existsSync(prod) ? prod : (fs.existsSync(dev) ? dev : null);
});
ipcMain.handle('client:install', async (ev, apkPath) => { await apks.installClientApk(apkPath); return true; });

ipcMain.handle('shell:openPath', (ev, p) => shell.openPath(p));
ipcMain.handle('logs:tail', (ev, name) => {
  try {
    const f = path.join(P.logs, name);
    const content = fs.readFileSync(f, 'utf8');
    return content.slice(-8000);
  } catch { return ''; }
});
