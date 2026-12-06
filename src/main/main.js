'use strict';
// DroidWeb — processus principal Electron.
// Mode CLI : DroidWeb --benchmark  (imprime le diagnostic JSON et quitte, sans fenêtre)
const { app, BrowserWindow, ipcMain, shell, dialog } = require('electron');
const path = require('path');
const os = require('os');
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
const ble = require('./bleAdvertise');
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
    webPortal.start()
      .then(() => log('🌐 Portail web disponible sur le port ' + P.portalPort))
      .catch((e) => log('⚠ Portail web indisponible : ' + e.message));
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

// 👁 Aperçu 100 % LOCAL (hors réseau) : PAS de port 8000, PAS de serveur web, PAS Internet.
// - image : adb exec-out screencap -p (boucle USB/locale uniquement)
// - contrôle : adb shell input tap/swipe/keyevent
// - test encodeur : adb forward vers le serveur scrcpy de l'appareil + client WebSocket direct
//   (module ws de ws-scrcpy) → compte les octets vidéo reçus, sans passer par ws-scrcpy.
let previewWin = null;
const { execFile } = require('child_process');
const adbBin = () => path.join(P.sdk, 'platform-tools', process.platform === 'win32' ? 'adb.exe' : 'adb');
async function previewSerial() {
  try {
    const out = await emu.adb(['devices']);
    const line = out.split('\n').slice(1).map((l) => l.trim()).filter(Boolean).find((l) => l.endsWith('device'));
    return line ? line.split(/\s+/)[0] : null;
  } catch { return null; }
}
let frameCount = 0;
let previewFramePromise = null;
ipcMain.handle('preview:open', async () => {
  const serial = await previewSerial();
  if (!serial) return { ok: false, error: 'Aucun appareil Android détecté — démarrez l\'émulateur d\'abord (▶️ Démarrer).' };
  if (previewWin && !previewWin.isDestroyed()) { previewWin.focus(); return { ok: true, udid: serial }; }
  previewWin = new BrowserWindow({
    width: 440, height: 920,
    title: 'DroidWeb — Aperçu local (adb, hors réseau)',
    webPreferences: { preload: path.join(__dirname, 'preload.js') },
  });
  previewWin.on('closed', () => { previewWin = null; });
  previewWin.loadFile(path.join(__dirname, '..', 'renderer', 'preview.html'));
  try {
    const st = loadState();
    const z = st.settings && st.settings.zoom;
    if (z) previewWin.webContents.setZoomFactor(z);
  } catch {}
  return { ok: true, udid: serial };
});
ipcMain.handle('preview:frame', async () => {
  if (previewFramePromise) return previewFramePromise;
  previewFramePromise = (async () => {
    const serial = await previewSerial();
    if (!serial) return { ok: false, error: 'pas d\'appareil' };
    return await new Promise((resolve) => {
      execFile(adbBin(), ['-s', serial, 'exec-out', 'screencap', '-p'], { encoding: 'buffer', maxBuffer: 64 * 1024 * 1024, timeout: 8000 }, async (err, stdout) => {
        if (err || !stdout || !stdout.length) return resolve({ ok: false, error: String(err && err.message || 'screencap vide').slice(0, 120) });
        let w = 0, h = 0;
        try {
          // PNG IHDR : largeur/hauteur en BE aux octets 16..24
          w = stdout.readUInt32BE(16); h = stdout.readUInt32BE(20);
        } catch {}
        frameCount++;
        if (!w || !h) {
          // repli : taille via wm size
          try {
            const s = await emu.adb(['-s', serial, 'shell', 'wm', 'size']);
            const m = s.match(/(\d+)x(\d+)/);
            if (m) { w = parseInt(m[1], 10); h = parseInt(m[2], 10); }
          } catch {}
        }
        resolve({ ok: true, data: stdout.toString('base64'), w, h, n: frameCount });
      });
    });
  })();
  try { return await previewFramePromise; }
  finally { previewFramePromise = null; }
});
ipcMain.handle('preview:tap', async (ev, x, y) => { const s = await previewSerial(); if (s) await emu.adb(['-s', s, 'shell', 'input', 'tap', String(x), String(y)]).catch(() => {}); return { ok: true }; });
ipcMain.handle('preview:swipe', async (ev, x1, y1, x2, y2, ms) => { const s = await previewSerial(); if (s) await emu.adb(['-s', s, 'shell', 'input', 'swipe', String(x1), String(y1), String(x2), String(y2), String(ms || 250)]).catch(() => {}); return { ok: true }; });
ipcMain.handle('preview:key', async (ev, code) => { const s = await previewSerial(); if (s) await emu.adb(['-s', s, 'shell', 'input', 'keyevent', String(code)]).catch(() => {}); return { ok: true }; });
// Test direct de l'encodeur : adb forward tcp:18886 -> tcp:8886 (serveur scrcpy sur l'appareil),
// connexion WebSocket locale, envoi des réglages vidéo (msg 101), comptage des octets reçus.
ipcMain.handle('preview:streamtest', async () => {
  const serial = await previewSerial();
  if (!serial) return { ok: false, error: 'pas d\'appareil Android' };
  try {
    const size = await emu.adb(['-s', serial, 'shell', 'wm', 'size']);
    const m = size.match(/(\d+)x(\d+)/);
    const W = m ? parseInt(m[1], 10) : 1080, H = m ? parseInt(m[2], 10) : 2400;
    await emu.adb(['-s', serial, 'forward', 'tcp:18886', 'tcp:8886']).catch(() => {});
    const WebSocket = require(path.join(P.ws, 'node_modules', 'ws'));
    return await new Promise((resolve) => {
      const ws = new WebSocket('ws://127.0.0.1:18886');
      let bytes = 0, msgs = 0;
      const t0 = Date.now();
      const done = (ok, error) => { try { ws.close(); } catch {}; const secs = (Date.now() - t0) / 1000; resolve({ ok, bytes, msgs, seconds: +secs.toFixed(1), error }); };
      ws.on('open', () => {
        const b = Buffer.alloc(44); let o = 0;
        b.writeUInt8(101, o); o += 1; b.writeInt32BE(8000000, o); o += 4; b.writeInt32BE(60, o); o += 4; b.writeInt8(10, o); o += 1;
        b.writeInt16BE(W & 0xfffe, o); o += 2; b.writeInt16BE(H & 0xfffe, o); o += 2; o += 8; b.writeInt8(0, o); o += 1; b.writeInt8(-1, o); o += 1;
        b.writeInt32BE(0, o); o += 4; b.writeInt32BE(0, o); o += 4; b.writeInt32BE(0, o);
        ws.send(b);
        setTimeout(() => done(bytes > 50000, bytes > 50000 ? null : '0 octet de vidéo reçu'), 5000);
      });
      ws.on('message', (d) => { msgs++; bytes += Buffer.from(d).length; });
      ws.on('error', (e) => done(false, e.message));
      ws.on('close', () => { /* si pas déjà résolu */ });
    });
  } catch (e) {
    return { ok: false, error: String(e.message || e).slice(0, 160) };
  }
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
  if (previewWin && !previewWin.isDestroyed()) previewWin.webContents.setZoomFactor(f);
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
  // QR d'appairage v2 : inclut une clé persistante (deviceId+deviceKey) reconnue à chaque reconnexion
  const paths = require('./paths');
  const st = paths.loadState();
  let qrDev = st.qrDevice;
  if (!qrDev || !qrDev.deviceId) {
    qrDev = paths.issueDevice('QR appairage');
    paths.saveState({ qrDevice: { deviceId: qrDev.deviceId, key: qrDev.key, name: qrDev.name } });
  }
  const pairPayload = JSON.stringify({ url, token, fp, v: 2, deviceId: qrDev.deviceId, deviceKey: qrDev.key });
  const pairQr = await QRCode.toDataURL(pairPayload, { margin: 1, width: 300 }).catch(() => null);
  return { url, localUrl: `https://localhost:${P.portalPort}/?token=${token}`, port: P.portalPort, ip, qrData, token, fp, pairQr, pairPayload, pairedCount: Object.keys(paths.pairedDevices()).length };
});
ipcMain.handle('portal:devices', () => webPortal.listDevices());
ipcMain.handle('portal:clients', () => webPortal.clientsStatus());
// Appareils appairés (clés persistantes) : liste + révocation
ipcMain.handle('portal:paired', (ev, forgetId) => {
  const paths = require('./paths');
  if (forgetId) paths.forgetDevice(forgetId);
  return Object.entries(paths.pairedDevices()).map(([id, d]) => ({ deviceId: id, name: d.name, since: d.since, lastSeen: d.lastSeen }));
});
ipcMain.handle('portal:open', async () => {
  const ip = emu.lanIP();
  shell.openExternal(`https://${ip || 'localhost'}:${P.portalPort}/?token=${require('./paths').pairToken()}`);
});

// ---------- Tunnel Internet (Cloudflare quick tunnel, gratuit, sans compte) ----------
ipcMain.handle('tunnel:start', async (ev, mode) => {
  const tunnel = require('./tunnel');
  const url = await tunnel.start(log, mode || 'auto');
  ble.refresh(blePayloadNow()); // l'annonce BLE indique que le relais Internet est actif
  // QR « Accès Internet » pour l'app mobile : JSON {url, token, mode:"internet", v:2, deviceId, deviceKey} — PAS de fp (cert Cloudflare tournant)
  const paths = require('./paths');
  const st = paths.loadState();
  let qrDev = st.qrDevice;
  if (!qrDev || !qrDev.deviceId || !qrDev.key) {
    qrDev = paths.issueDevice('Appareil Internet');
    paths.saveState({ qrDevice: { deviceId: qrDev.deviceId, key: qrDev.key, name: qrDev.name } });
  }
  const pairPayload = JSON.stringify({ url, token: paths.pairToken(), mode: 'internet', v: 2, deviceId: qrDev.deviceId, deviceKey: qrDev.key });
  const pairQr = await QRCode.toDataURL(pairPayload, { margin: 1, width: 300 }).catch(() => null);
  return { url, pairQr, pairPayload, via: require('./tunnel').status().via };
});
ipcMain.handle('tunnel:stop', () => { const r = require('./tunnel').stop(); ble.refresh(blePayloadNow()); return r; });
ipcMain.handle('tunnel:status', () => require('./tunnel').status());

// ---------- Annonce Bluetooth LE (appairage sans QR, macOS) ----------
function blePayloadNow() {
  return { ip: emu.lanIP() || '127.0.0.1', port: P.portalPort, name: os.hostname(), internet: require('./tunnel').status().active === true };
}
ipcMain.handle('ble:status', () => ble.status());
ipcMain.handle('ble:start', () => {
  const r = ble.start(blePayloadNow(), log);
  if (r.ok) ble.refresh(blePayloadNow());
  return r;
});
ipcMain.handle('ble:stop', () => ble.stop(log));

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
  const out = await emu.adb(['install', '-r', apks.resolveLocalApk(name)]);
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
const ALLOWED_LOGS = new Set(['emulator.err.log', 'emulator.log', 'ws.err.log', 'ws.log']);
ipcMain.handle('logs:tail', (ev, name) => {
  try {
    if (typeof name !== 'string' || !ALLOWED_LOGS.has(name)) return '';
    const root = fs.realpathSync(P.logs);
    const f = fs.realpathSync(path.join(root, name));
    const rel = path.relative(root, f);
    if (!rel || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel) || !fs.statSync(f).isFile()) return '';
    const content = fs.readFileSync(f, 'utf8');
    return content.slice(-8000);
  } catch { return ''; }
});
