'use strict';
// DroidWeb — processus principal Electron.
// Mode CLI : DroidWeb --benchmark  (imprime le diagnostic JSON et quitte, sans fenêtre)
const { app, BrowserWindow, ipcMain, shell, dialog, session } = require('electron');
const path = require('path');
const fs = require('fs');
const QRCode = require('qrcode');
const { P, ensureDirs, loadState, saveState } = require('./paths');
const { runBenchmark } = require('./benchmark');
const { recommend, verdict } = require('./recommend');
const installer = require('./installer');
const emu = require('./emulatorControl');
const apks = require('./apkManager');
const updater = require('./updater');
const webPortal = require('./webPortal');
const audioBridge = require('./audioBridge');

function resolveClientApk() {
  const prod = path.join(process.resourcesPath, 'DroidWeb-Client.apk');
  const dev = path.join(__dirname, '..', '..', 'assets', 'client', 'DroidWeb-Client.apk');
  return fs.existsSync(prod) ? prod : (fs.existsSync(dev) ? dev : null);
}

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
if (process.argv.includes('--check-update')) {
  // updater.js importe electron : en CLI pur, simule la vérif via l'API GitHub
  (async () => {
    const https = require('https');
    const get = (url) => new Promise((res, rej) => https.get(url, { headers: { 'User-Agent': 'DroidWeb-Updater' } }, (r) => {
      let d = ''; r.on('data', (c) => (d += c)); r.on('end', () => res(JSON.parse(d)));
    }).on('error', rej));
    const rel = await get('https://api.github.com/repos/happybug01/DroidWeb/releases/latest');
    const pkg = require('../../package.json');
    console.log(JSON.stringify({ current: pkg.version, latest: rel.tag_name, assets: (rel.assets || []).map((a) => a.name) }, null, 2));
    process.exit(0);
  })();
  return;
}

ensureDirs();
let win = null;
let currentPage = 'dashboard';
let quitting = false;

const DEFAULT_SETTINGS = {
  quality: { preset: 'auto' },   // auto | haute | latence | manuel + vBitrate/vMaxFps/vMaxSize/vIFrame/vCodec
  emulatorAudio: true,           // son de l'Android sur cet ordinateur
  autoResume: false,             // redémarrer Android automatiquement au lancement
  lastPage: 'dashboard',
};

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
  // applique le zoom mémorisé (grandes polices)
  try {
    const st = loadState();
    const z = st.settings && st.settings.zoom;
    if (z) setTimeout(() => { try { win.webContents.setZoomFactor(z); } catch {} }, 800);
  } catch {}
}

app.whenReady().then(() => {
  createWindow();
  // 🧹 Supprime les fichiers de la mise à jour précédente (déjà appliquée au lancement)
  try { updater.cleanupUpdateDir(); } catch {}
  // Portail web (accès navigateur depuis le Wi-Fi) : démarré dès le lancement de l'app
  try {
    webPortal.setClientApkPath(resolveClientApk());
    webPortal.start().then(() => log('🌐 Portail web disponible sur le port ' + P.portalPort));
  } catch (e) { log('⚠ Portail web indisponible : ' + e.message); }
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
  // Reprise automatique d'Android si demandé dans les réglages (persistance « comme Steam »)
  try {
    const st = loadState();
    const s = { ...DEFAULT_SETTINGS, ...(st.settings || {}) };
    if (s.autoResume && st.avd) {
      setTimeout(async () => {
        try {
          log('🔁 Reprise automatique d\'Android (réglage activé) …');
          await emu.startEmulator(log);
          await emu.startServer(log);
          if (s.audioToPhone) { try { audioBridge.start(log); } catch {} }
          send('emu:auto-started', await emu.status());
        } catch (e) { log('⚠ Reprise auto impossible : ' + e.message); }
      }, 3000);
    }
  } catch {}
  // Vérification silencieuse des mises à jour 20 s après le lancement (app packagée seulement)
  if (app.isPackaged) {
    setTimeout(async () => {
      try {
        const info = await updater.check();
        if (info.updateAvailable) send('update:available', info);
      } catch (e) { /* pas de réseau : on ignore */ }
    }, 20000);
  }
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
// Écran de fermeture « Fermeture de DroidWeb… » + sauvegarde de l'état (persistance stockage)
app.on('before-quit', (e) => {
  if (quitting) { webPortal.stop(); return; }
  e.preventDefault();
  quitting = true;
  try { saveState({ lastPage: currentPage, closedAt: new Date().toISOString() }); } catch {}
  send('app:closing');
  setTimeout(() => { try { webPortal.stop(); audioBridge.stop(); } catch {} app.exit(0); }, 1700);
});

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
ipcMain.handle('avds:list', () => emu.listAvds());
ipcMain.handle('avds:select', (ev, name) => { saveState({ selectedAvd: name }); return emu.selectedAvd(); });
ipcMain.handle('emu:start', async () => {
  log('=== Démarrage ===');
  const s = await emu.startEmulator(log);
  await emu.startServer(log);
  // Pont audio vers téléphone/navigateur si activé dans les réglages
  const st = loadState();
  if (st.settings && st.settings.audioToPhone) {
    try { audioBridge.start(log); } catch (e) { log('⚠ Audio: ' + e.message); }
  }
  return s;
});
ipcMain.handle('emu:stop', async () => { await emu.stopAll(log); return emu.status(); });
ipcMain.handle('emu:openWelcome', async () => {
  const info = await emu.openWelcome(log);
  const qrData = await QRCode.toDataURL(info.url, { margin: 1, width: 260 });
  shell.openPath(P.welcome).catch(() => {});
  return { ...info, qrData };
});
ipcMain.handle('emu:openBrowser', async () => {
  const ip = emu.lanIP();
  shell.openExternal(`https://${ip || 'localhost'}:${P.port}/?token=${require('./paths').pairToken()}`);
});

// 👁 Aperçu LOCAL dans l'app (boucle 127.0.0.1, aucun réseau) : sert à vérifier que
// l'émulateur produit bien de la vidéo AVANT de tester sur le téléphone.
let previewWin = null;
ipcMain.handle('preview:open', async () => {
  const { pairToken } = require('./paths');
  const token = pairToken();
  const devices = await webPortal.listDevices().catch(() => []);
  const serial = devices[0] && devices[0].serial;
  if (!serial) return { ok: false, error: 'Aucun appareil Android détecté — démarrez l\'émulateur d\'abord (▶️ Démarrer).' };
  const params = new URLSearchParams({
    action: 'stream',
    udid: serial,
    player: 'mse',
    fitToScreen: '1',
    ws: `wss://localhost:${P.port}/?action=goog-device-list&token=${encodeURIComponent(token)}`,
  });
  // ⚠ pas de "/" entre le token et "#!" : sinon searchParams.get("token") renvoie "TOKEN/" → 403
  const url = `https://localhost:${P.port}/?token=${encodeURIComponent(token)}#!${params.toString()}`;
  // session dédiée qui accepte le certificat auto-signé (localhost uniquement)
  const ses = session.fromPartition('persist:droidweb-preview');
  ses.setCertificateVerifyProc((req, cb) => cb(0));
  if (previewWin && !previewWin.isDestroyed()) {
    previewWin.loadURL(url);
    previewWin.focus();
  } else {
    previewWin = new BrowserWindow({
      width: 420, height: 880,
      title: 'DroidWeb — Aperçu local (127.0.0.1)',
      webPreferences: { session: ses },
    });
    previewWin.on('closed', () => { previewWin = null; });
    previewWin.loadURL(url);
  }
  return { ok: true, url, udid: serial };
});

// ---------- Portail web (accès navigateur) ----------
// ---------- Réglages persistants (stockage) ----------
ipcMain.handle('settings:get', () => {
  const st = loadState();
  return { ...DEFAULT_SETTINGS, ...(st.settings || {}), avd: st.avd || null };
});
ipcMain.handle('settings:save', (ev, patch) => {
  const st = loadState();
  const settings = { ...DEFAULT_SETTINGS, ...(st.settings || {}), ...(patch || {}) };
  saveState({ settings });
  return settings;
});
ipcMain.handle('ui:page', (ev, page) => { currentPage = page || 'dashboard'; });
// Taille du texte de l'interface (accessibilité grandes polices) : zoom 0.8 – 2.0
ipcMain.handle('ui:zoom', (ev, factor) => {
  const f = Math.min(2.0, Math.max(0.8, Number(factor) || 1));
  if (win && !win.isDestroyed()) win.webContents.setZoomFactor(f);
  const st = loadState();
  saveState({ settings: { ...(st.settings || {}), zoom: f } });
  return f;
});

ipcMain.handle('portal:info', async () => {
  const { pairToken, certFingerprint } = require('./paths');
  const ip = emu.lanIP();
  const token = pairToken();
  const fp = certFingerprint();
  const url = `https://${ip || 'localhost'}:${P.portalPort}/?token=${token}`;
  const qrData = await QRCode.toDataURL(url, { margin: 1, width: 260 }).catch(() => null);
  // QR d'appairage complet pour l'app mobile : JSON {url, token, fp}
  const pairPayload = JSON.stringify({ url, token, fp, v: 1 });
  const pairQr = await QRCode.toDataURL(pairPayload, { margin: 1, width: 300 }).catch(() => null);
  return { url, localUrl: `https://localhost:${P.portalPort}/?token=${token}`, port: P.portalPort, ip, qrData, token, fp, pairQr, pairPayload };
});
ipcMain.handle('portal:devices', () => webPortal.listDevices());
ipcMain.handle('portal:open', async () => {
  const ip = emu.lanIP();
  shell.openExternal(`https://${ip || 'localhost'}:${P.portalPort}/?token=${require('./paths').pairToken()}`);
});

// ---------- Pont audio (son de l'Android → téléphone/navigateur) ----------
ipcMain.handle('audio:status', () => audioBridge.status());
ipcMain.handle('audio:start', async () => {
  const ok = audioBridge.start(log);
  const st = loadState();
  saveState({ settings: { ...(st.settings || {}), audioToPhone: ok } });
  return { ...audioBridge.status(), ok };
});
ipcMain.handle('audio:stop', async () => {
  audioBridge.stop(log);
  const st = loadState();
  saveState({ settings: { ...(st.settings || {}), audioToPhone: false } });
  return audioBridge.status();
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

ipcMain.handle('client:apkPath', () => resolveClientApk());
ipcMain.handle('client:install', async (ev, apkPath) => { await apks.installClientApk(apkPath); return true; });

ipcMain.handle('shell:openPath', (ev, p) => shell.openPath(p));

// ---------- Mise à jour intégrée ----------
ipcMain.handle('update:check', () => updater.check());
ipcMain.handle('update:install', async (ev, info) => {
  const res = await updater.downloadAndApply(info, ({ done, total }) => send('update:progress', { done, total, name: info.asset.name }));
  if (res.ok) {
    send('update:ready', res);
    setTimeout(() => app.quit(), 1500); // le script détaché remplace le binaire pendant la fermeture
  }
  return res;
});
ipcMain.handle('logs:tail', (ev, name) => {
  try {
    const f = path.join(P.logs, name);
    const content = fs.readFileSync(f, 'utf8');
    return content.slice(-8000);
  } catch { return ''; }
});
