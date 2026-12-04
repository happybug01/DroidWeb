'use strict';
// Contrôle de l'émulateur Android + du serveur web ws-scrcpy + page d'accueil/QR.
const os = require('os');
const fs = require('fs');
const path = require('path');
const net = require('net');
const { spawn, execSync } = require('child_process');
const { P, ensureDirs, loadState, saveState, pairToken } = require('./paths');
const { toolPaths, envWithTools, run } = require('./installer');

const running = { emulator: null, server: null };

function adbBin() { return toolPaths().adb; }
function emuBin() { return toolPaths().emu; }

async function adb(args, timeout = 20000) {
  const r = await run(adbBin(), args, {});
  return r.out;
}

function listAvds() {
  const out = [];
  try {
    for (const f of fs.readdirSync(P.avdHome)) {
      if (!f.endsWith('.ini')) continue;
      const name = f.slice(0, -4);
      let api = null, imageType = null, arch = null;
      try {
        const cfg = fs.readFileSync(path.join(P.avdHome, name + '.avd', 'config.ini'), 'utf8');
        const m = cfg.match(/image\.sysdir\.1\s*=\s*system-images\/android-(\d+)\/([^/]+)\/([^/]+)/);
        if (m) { api = parseInt(m[1], 10); imageType = m[2]; arch = m[3]; }
      } catch {}
      out.push({ name, api, imageType, arch });
    }
  } catch {}
  out.sort((a, b) => (b.api || 0) - (a.api || 0));
  return out;
}

function selectedAvd() {
  const st = loadState();
  const avds = listAvds();
  if (st.selectedAvd && avds.some((a) => a.name === st.selectedAvd)) return st.selectedAvd;
  return st.avd || (avds[0] && avds[0].name) || null;
}

// Supprime automatiquement les AVD invalides ou obsolètes :
// - API < 30 (Android 9/10) : encodeur H.264 de l'émulateur cassé → écran blanc
// - image système absente du disque (ex. images android-28/29 supprimées)
let avdPurgeDone = false;
function purgeUnsupportedAvds(log = () => {}) {
  if (avdPurgeDone) return;
  avdPurgeDone = true;
  try {
    const MIN_API = 30;
    const st = loadState();
    for (const a of listAvds()) {
      let obsolete = false, why = '';
      if (!a.api) { obsolete = true; why = 'config.ini illisible (API inconnue)'; }
      else if (a.api < MIN_API) { obsolete = true; why = `Android API ${a.api} < ${MIN_API} : encodeur H.264 cassé, écran blanc`; }
      if (a.api && a.imageType && a.arch) {
        const imgDir = path.join(P.sdk, 'system-images', `android-${a.api}`, a.imageType, a.arch);
        if (!fs.existsSync(imgDir)) { obsolete = true; why = `image système manquante (${imgDir})`; }
      }
      if (obsolete) {
        log(`🗑 Suppression de l'appareil « ${a.name} » (${why})`);
        try { fs.rmSync(path.join(P.avdHome, a.name + '.ini'), { force: true }); } catch {}
        try { fs.rmSync(path.join(P.avdHome, a.name + '.avd'), { recursive: true, force: true }); } catch {}
        if (st.selectedAvd === a.name || st.avd === a.name) {
          const { selectedAvd: _s, avd: _a, ...rest } = st;
          try { saveState(rest); } catch {}
        }
      }
    }
  } catch {}
}

async function status() {
  purgeUnsupportedAvds();
  const st = loadState();
  let devices = '';
  try { devices = await adb(['devices']); } catch {}
  const emuRunning = /emulator-\d+\s+device/.test(devices);
  const portOpen = await new Promise((resolve) => {
    const s = net.connect(P.port, '127.0.0.1');
    s.on('connect', () => { s.end(); resolve(true); });
    s.on('error', () => resolve(false));
    setTimeout(() => { s.destroy(); resolve(false); }, 1500);
  });
  const avd = selectedAvd();
  const avds = listAvds();
  return { installed: !!avd, avd, api: st.api || null, imageType: st.imageType || null, avds, emulatorRunning: emuRunning, serverRunning: portOpen, port: P.port, portalPort: P.portalPort };
}

function lanIP() {
  const ifaces = os.networkInterfaces();
  for (const name of Object.keys(ifaces)) {
    for (const i of ifaces[name] || []) {
      if (i.family === 'IPv4' && !i.internal) {
        if (/^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(i.address)) return i.address;
      }
    }
  }
  for (const name of Object.keys(ifaces)) {
    for (const i of ifaces[name] || []) if (i.family === 'IPv4' && !i.internal) return i.address;
  }
  return null;
}

// RAM libre (Go) — macOS via vm_stat, Linux via /proc/meminfo
function memFreeGB() {
  try {
    if (process.platform === 'darwin') {
      const out = execSync('vm_stat').toString();
      const page = parseInt((out.match(/page size of (\d+) bytes/) || [0, 16384])[1], 10);
      const free = parseInt((out.match(/Pages free:\s+(\d+)/) || [0, 0])[1], 10);
      const spec = parseInt((out.match(/Pages speculative:\s+(\d+)/) || [0, 0])[1], 10);
      const purge = parseInt((out.match(/Pages purgeable:\s+(\d+)/) || [0, 0])[1], 10);
      return ((free + spec + purge) * page) / 1e9;
    }
    if (process.platform === 'linux') {
      const out = fs.readFileSync('/proc/meminfo', 'utf8');
      const avail = parseInt((out.match(/MemAvailable:\s+(\d+) kB/) || [0, 0])[1], 10);
      return (avail * 1024) / 1e9;
    }
  } catch {}
  return null;
}

// Tue les processus qemu orphelins d'anciennes sessions (ils mangent la RAM et bloquent le boot)
function killOrphanQemu() {
  try {
    if (process.platform === 'win32') return;
    execSync("pkill -f 'qemu-system.*droidweb' 2>/dev/null || true");
  } catch {}
}

async function waitBoot(log, child, tries = 400) {
  for (let i = 0; i < tries; i++) {
    await new Promise((r) => setTimeout(r, 3000));
    // Le process qemu est mort → arrêt immédiat avec la vraie cause
    if (child && child.exitCode !== null) return false;
    try {
      const out = await adb(['shell', 'getprop', 'sys.boot_completed']);
      if (out.trim() === '1') return true;
    } catch {}
    if (log && i % 10 === 0) log(`   … en attente du démarrage d'Android (${Math.round(i * 3 / 60)} min écoulées)`);
  }
  return false;
}

function tailLog(file, n = 6) {
  try {
    const lines = fs.readFileSync(file, 'utf8').trim().split('\n');
    return lines.slice(-n).join('\n');
  } catch { return ''; }
}


// Garantit que le serveur scrcpy tourne sur l'émulateur (port 8886). Sans lui, ws-scrcpy
// renvoie « scrcpy_initial » en boucle mais n'envoie JAMAIS de vidéo → écran noir côté téléphone
// alors que la console dit « flux OK ».
async function ensureScrcpyServer(log = () => {}) {
  const serial = 'emulator-5554';
  try {
    const pidOut = await adb(['-s', serial, 'shell', 'cat /data/local/tmp/ws_scrcpy.pid 2>/dev/null']).catch(() => '');
    const pid = parseInt(String(pidOut).trim(), 10);
    if (pid && !isNaN(pid)) {
      const alive = await adb(['-s', serial, 'shell', `ps -p ${pid} -o comm= 2>/dev/null`]).catch(() => '');
      if (String(alive).includes('app_process')) { log('✔ Serveur scrcpy déjà actif (pid ' + pid + ', port 8886).'); return true; }
    }
    const jar = [path.join(P.ws, 'vendor/Genymobile/scrcpy/scrcpy-server.jar'),
                 path.join(P.ws, 'dist/vendor/Genymobile/scrcpy/scrcpy-server.jar')].find((j) => fs.existsSync(j));
    if (!jar) { log('⚠ scrcpy-server.jar introuvable dans ' + P.ws); return false; }
    log('🔧 Démarrage du serveur scrcpy sur l\'Android (port 8886)…');
    await adb(['-s', serial, 'push', jar, '/data/local/tmp/scrcpy-server.jar']);
    await adb(['-s', serial, 'shell', 'rm -f /data/local/tmp/ws_scrcpy.pid']);
    await adb(['-s', serial, 'shell', 'CLASSPATH=/data/local/tmp/scrcpy-server.jar nohup app_process / com.genymobile.scrcpy.Server 1.19-ws8 web ERROR 8886 false >/data/local/tmp/scrcpy-out.log 2>&1 &']);
    for (let i = 0; i < 10; i++) {
      await new Promise((r) => setTimeout(r, 1000));
      const p2 = await adb(['-s', serial, 'shell', 'cat /data/local/tmp/ws_scrcpy.pid 2>/dev/null']).catch(() => '');
      if (String(p2).trim()) { log('✔ Serveur scrcpy démarré (pid ' + String(p2).trim() + ', port 8886) — le flux vidéo peut passer.'); return true; }
    }
    log('⚠ Serveur scrcpy non détecté après 10 s — détail dans /data/local/tmp/scrcpy-out.log sur l\'appareil.');
    return false;
  } catch (e) { log('⚠ ensureScrcpyServer: ' + e.message); return false; }
}

async function startEmulator(log = () => {}) {
  ensureDirs();
  const st = loadState();
  const avd = selectedAvd();
  if (!avd) throw new Error('Aucun appareil installé : lancez d\'abord l\'installation.');
  // Garde : Android 9/10 (API < 30) non supportés (encodeur H.264 de l'émulateur cassé → écran blanc)
  const MIN_API = 30;
  const avdInfo = listAvds().find((a) => a.name === avd);
  if (avdInfo && avdInfo.api && avdInfo.api < MIN_API) {
    throw new Error(`L'appareil « ${avd} » est en Android API ${avdInfo.api} : non supporté (l'encodeur vidéo de l'émulateur échoue, écran blanc). Choisissez un appareil Android 11 (API 30) ou plus récent.`);
  }
  const s = await status();
  if (s.emulatorRunning) { log('ℹ L\'émulateur tourne déjà.'); return s; }

  await adb(['start-server']);
  // Nettoyage des qemu zombies + contrôle RAM avant de lancer
  killOrphanQemu();
  const ramCfg = (() => {
    try {
      const c = fs.readFileSync(path.join(P.avdHome, avd + '.avd', 'config.ini'), 'utf8');
      return parseInt((c.match(/hw\.ramSize=(\d+)/) || [0, 3072])[1], 10) / 1024;
    } catch { return 3; }
  })();
  const freeGB = memFreeGB();
  if (freeGB !== null && freeGB < ramCfg + 1.5) {
    log(`⚠ Mémoire faible : ~${freeGB.toFixed(1)} Go libres pour ${ramCfg.toFixed(0)} Go demandés par Android. Le démarrage peut être très lent — fermez d'autres applications ou réduisez la RAM de l'appareil (onglet Installer).`);
  }
  log(`🚀 Lancement d'Android (${avd}) — 1 à 3 min au premier démarrage (jusqu'à ~20 min si la machine est chargée) ...`);
  const st2 = loadState();
  const audioOn = !(st2.settings && st2.settings.emulatorAudio === false);
  // Quick-boot : on NE met PAS -no-snapshot → l'émulateur reprend le snapshot du boot précédent
  // (démarrage en quelques secondes au lieu de 1-3 min). -no-boot-anim + caméras off + réseau full speed.
  const args = ['-avd', avd, '-no-window', '-no-boot-anim', '-camera-back', 'none', '-camera-front', 'none',
    '-netspeed', 'full', '-netdelay', 'none', ...(audioOn ? [] : ['-no-audio']), '-gpu', 'swiftshader_indirect'];
  if (audioOn) log('🔊 Son de l\'Android activé sur cet ordinateur.');
  const child = spawn(emuBin(), args, { env: envWithTools(), detached: process.platform !== 'win32', stdio: ['ignore', fs.openSync(path.join(P.logs, 'emulator.log'), 'a'), fs.openSync(path.join(P.logs, 'emulator.err.log'), 'a')] });
  if (process.platform !== 'win32') child.unref();
  running.emulator = child;

  const booted = await waitBoot(log, child);
  if (!booted) {
    const tail = tailLog(path.join(P.logs, 'emulator.err.log')) || tailLog(path.join(P.logs, 'emulator.log'));
    throw new Error(`Android n'a pas démarré (process qemu ${child.exitCode === null ? 'bloqué, machine probablement saturée en RAM — réduisez hw.ramSize ou fermez des apps' : 'mort, code ' + child.exitCode}). Dernières lignes du log :\n${tail}\nLog complet : ~/DroidWeb/logs/emulator.err.log`);
  }
  log('✔ Android est démarré.');
  await ensureScrcpyServer(log); // serveur scrcpy (flux vidéo) indispensable

  // Installe les APK déposés en attente
  try {
    const apks = fs.readdirSync(P.apks).filter((f) => f.endsWith('.apk'));
    for (const a of apks) {
      log(`📦 Installation de ${a} ...`);
      await adb(['install', '-r', path.join(P.apks, a)]);
    }
  } catch (e) { log('⚠ ' + e.message); }
  return await status();
}

function ensureCerts() {
  // Copie le certificat auto-signé embarqué (assets/certs, dans l'asar en prod) vers ~/DroidWeb/certs
  try {
    fs.mkdirSync(P.certs, { recursive: true });
    const srcDir = path.join(__dirname, '..', '..', 'assets', 'certs');
    for (const f of ['cert.pem', 'key.pem']) {
      const dst = path.join(P.certs, f);
      if (!fs.existsSync(dst) && fs.existsSync(path.join(srcDir, f))) fs.copyFileSync(path.join(srcDir, f), dst);
    }
  } catch {}
  return fs.existsSync(path.join(P.certs, 'cert.pem')) && fs.existsSync(path.join(P.certs, 'key.pem'));
}

function writeWsScrcpyHttpsConfig() {
  // Force ws-scrcpy en HTTPS (secure:true) avec notre certificat auto-signé, port 8000
  if (!ensureCerts()) return null;
  const cfg = [
    'server:',
    '  - secure: true',
    `    port: ${P.port}`,
    '    options:',
    `      certPath: ${path.join(P.certs, 'cert.pem')}`,
    `      keyPath: ${path.join(P.certs, 'key.pem')}`,
    'runGoogTracker: true',
    'runApplTracker: false',
    '',
  ].join('\n');
  const cfgPath = path.join(P.ws, 'droidweb-https.yaml');
  try { fs.writeFileSync(cfgPath, cfg); } catch {}
  return cfgPath;
}

async function startServer(log = () => {}) {
  const portOpen = (await status()).serverRunning;
  if (portOpen) { log('ℹ Le serveur web tourne déjà.'); await ensureScrcpyServer(log); return true; }
  if (!fs.existsSync(P.ws)) throw new Error('ws-scrcpy non installé : lancez l\'installation.');
  log('🌐 Démarrage de l\'interface web (HTTPS, port ' + P.port + ') ...');
  const httpsCfg = writeWsScrcpyHttpsConfig();
  const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  // Si les assets web sont déjà compilés (dist/index.js), lancer le serveur directement
  // (évite le rebuild webpack à chaque démarrage) ; sinon retomber sur « npm start » à la racine.
  const distIndex = path.join(P.ws, 'dist', 'index.js');
  const useDist = fs.existsSync(distIndex);
  const srvEnv = { ...envWithTools(), DROIDWEB_TOKEN: pairToken(), ...(httpsCfg ? { WS_SCRCPY_CONFIG: httpsCfg } : {}) };
  const child = useDist
    ? spawn(path.join(toolPaths().nodeBin, process.platform === 'win32' ? 'node.exe' : 'node'), ['index.js'], { cwd: path.join(P.ws, 'dist'), env: srvEnv, detached: process.platform !== 'win32', stdio: ['ignore', fs.openSync(path.join(P.logs, 'ws.log'), 'a'), fs.openSync(path.join(P.logs, 'ws.err.log'), 'a')] })
    : spawn(path.join(toolPaths().nodeBin, npmCmd), ['start'], { cwd: P.ws, env: srvEnv, detached: process.platform !== 'win32', stdio: ['ignore', fs.openSync(path.join(P.logs, 'ws.log'), 'a'), fs.openSync(path.join(P.logs, 'ws.err.log'), 'a')] });
  if (process.platform !== 'win32') child.unref();
  running.server = child;
  try { fs.writeFileSync(path.join(P.root, 'ws.pid'), String(child.pid)); } catch {}
  for (let i = 0; i < 40; i++) {
    await new Promise((r) => setTimeout(r, 3000));
    if ((await status()).serverRunning) { log('✔ Interface web prête.'); await ensureScrcpyServer(log); return true; }
  }
  throw new Error('L\'interface web ne répond pas sur le port ' + P.port + ' (voir ~/DroidWeb/logs/ws.err.log)');
}

async function stopAll(log = () => {}) {
  // Arrêt propre d'abord : « adb emu kill » laisse à qemu le temps de sauvegarder le snapshot (quick-boot)
  try { await adb(['emu', 'kill']); } catch {}
  // Attendre que qemu s'arrête vraiment (jusqu'à 10 s) AVANT le pkill, sinon le snapshot n'est pas écrit
  for (let i = 0; i < 10; i++) {
    await new Promise((r) => setTimeout(r, 1000));
    const gone = await new Promise((resolve) => {
      const s = net.connect(5554, '127.0.0.1');
      s.on('connect', () => { s.destroy(); resolve(false); });
      s.on('error', () => resolve(true));
      setTimeout(() => { s.destroy(); resolve(true); }, 1500);
    });
    if (gone) break;
  }
  try {
    if (process.platform === 'win32') {
      execSync(`taskkill /F /IM emulator.exe /T 2>nul & taskkill /F /IM node.exe /FI "WINDOWTITLE eq *" 2>nul`, { shell: true });
    } else {
      execSync("pkill -f 'ws-scrcpy' ; pkill -f 'emulator.*droidweb' ; true");
    }
  } catch {}
  try {
    const pid = parseInt(fs.readFileSync(path.join(P.root, 'ws.pid'), 'utf8'), 10);
    if (pid) process.kill(pid, 'SIGTERM');
    fs.unlinkSync(path.join(P.root, 'ws.pid'));
  } catch {}
  if (running.emulator) { try { running.emulator.kill(); } catch {} running.emulator = null; }
  if (running.server) { try { running.server.kill(); } catch {} running.server = null; }
  saveState({ lastStoppedAt: new Date().toISOString() });
  log('⏹ DroidWeb est arrêté.');
}

function welcomePage(url) {
  return `<!DOCTYPE html>
<html lang="fr"><head><meta charset="utf-8"><title>DroidWeb est prêt !</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
body{margin:0;font-family:-apple-system,system-ui,'Segoe UI',Roboto,sans-serif;background:radial-gradient(120% 100% at 15% 10%,#1a237e 0%,transparent 55%),radial-gradient(120% 120% at 90% 100%,#311b92 0%,transparent 60%),#0a0e1a;color:#fff;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:24px;box-sizing:border-box}
.card{max-width:620px;width:100%;background:rgba(255,255,255,.07);border:1px solid rgba(255,255,255,.14);border-radius:28px;padding:36px}
h1{margin:0 0 6px;font-size:30px}
.ok{color:#8bc34a;font-weight:600}
.grid{display:grid;grid-template-columns:1fr 1fr;gap:16px;margin-top:22px}
@media(max-width:560px){.grid{grid-template-columns:1fr}}
.box{background:rgba(255,255,255,.08);border-radius:18px;padding:18px}
a.btn{display:inline-block;margin-top:12px;padding:12px 22px;border-radius:999px;background:#00897b;color:#fff;text-decoration:none;font-weight:600}
.url{font-family:ui-monospace,monospace;font-size:17px;background:#0009;padding:10px 12px;border-radius:10px;word-break:break-all;margin-top:10px}
#qr{margin:12px auto 0;width:fit-content;background:#fff;border-radius:14px;padding:12px}
.note{font-size:12px;color:#ffffff88;margin-top:14px;line-height:1.6}
</style></head>
<body><div class="card">
<h1>Android est prêt ! 🤖</h1>
<div class="ok">Le vrai Android tourne désormais sur cet ordinateur.</div>
<div class="grid">
<div class="box"><b>Sur cet ordinateur</b><br><a class="btn" href="${url}" target="_blank">Ouvrir Android</a></div>
<div class="box"><b>Téléphone / tablette</b> (même Wi-Fi)<br><div class="url">${url}</div><div id="qr"></div></div>
</div>
<div class="note">Scannez le QR code avec l'appareil photo du téléphone, ou installez l'application <b>DroidWeb Client</b> depuis l'onglet « Mes APK » de l'app. Android est une marque de Google LLC.</div>
</div>
<script src="https://cdn.jsdelivr.net/npm/qrcode-generator@1.4.4/qrcode.min.js"></script>
<script>
var url=${JSON.stringify(url)};
try{var q=qrcode(0,"M");q.addData(url);q.make();document.getElementById("qr").innerHTML=q.createSvgTag({cellSize:4,margin:1});}catch(e){}
</script></body></html>`;
}

async function openWelcome(log = () => {}) {
  const ip = lanIP() || 'ADRESSE-IP';
  const url = `https://${ip}:${P.port}/?token=${pairToken()}`;
  ensureDirs();
  fs.writeFileSync(P.welcome, welcomePage(url));
  return { url, localUrl: `http://localhost:${P.port}`, ip };
}

module.exports = { status, startEmulator, startServer, stopAll, openWelcome, lanIP, adb, listAvds, selectedAvd, ensureScrcpyServer };
