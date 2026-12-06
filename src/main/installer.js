'use strict';
// Installation complète et autonome : JDK 17, Node 20, outils Android Google,
// image système choisie (avec ou sans Google), création de l'AVD, ws-scrcpy.
const os = require('os');
const fs = require('fs');
const path = require('path');
const { execFileSync, spawn } = require('child_process');
const { P, ensureDirs, loadState, saveState } = require('./paths');
const { download, extract, firstSubdir } = require('./downloader');

const NODE_VER = 'v20.18.1';

function urls() {
  const p = process.platform, a = process.arch;
  const jdkArch = a === 'arm64' ? (p === 'darwin' ? 'aarch64' : 'aarch64') : 'x64';
  const jdkPlat = { darwin: 'mac', linux: 'linux', win32: 'windows' }[p];
  const nodePlat = { darwin: p === 'darwin' ? (a === 'arm64' ? 'darwin-arm64' : 'darwin-x64') : 'darwin-x64', linux: 'linux-x64', win32: 'win-x64' }[p];
  const nodeExt = p === 'win32' ? 'zip' : 'tar.gz';
  const tools = {
    darwin: 'commandlinetools-mac-11076708_latest.zip',
    linux: 'commandlinetools-linux-11076708_latest.zip',
    win32: 'commandlinetools-win-11076708_latest.zip',
  }[p];
  return {
    jdk: `https://api.adoptium.net/v3/binary/latest/17/ga/${jdkPlat}/${jdkArch}/jdk/hotspot/normal/eclipse?project=jdk`,
    node: `https://nodejs.org/dist/${NODE_VER}/node-${NODE_VER}-${nodePlat}.${nodeExt}`,
    tools: `https://dl.google.com/android/repository/${tools}`,
    ws: 'https://github.com/NetrisTV/ws-scrcpy/archive/refs/heads/master.zip',
  };
}

function toolPaths() {
  const isWin = process.platform === 'win32';
  const sdkman = path.join(P.sdk, 'cmdline-tools', 'latest', 'bin', isWin ? 'sdkmanager.bat' : 'sdkmanager');
  const avdman = path.join(P.sdk, 'cmdline-tools', 'latest', 'bin', isWin ? 'avdmanager.bat' : 'avdmanager');
  const adb = path.join(P.sdk, 'platform-tools', isWin ? 'adb.exe' : 'adb');
  const emu = path.join(P.sdk, 'emulator', isWin ? 'emulator.exe' : 'emulator');
  let javaHome = '';
  const jdkX = path.join(P.jdk, 'x');
  if (fs.existsSync(jdkX)) {
    const root = firstSubdir(jdkX, /^jdk-/i);
    // Sur macOS, le vrai Home est dans le bundle : jdk-17.../Contents/Home
    javaHome = (process.platform === 'darwin' && fs.existsSync(path.join(root, 'Contents', 'Home')))
      ? path.join(root, 'Contents', 'Home')
      : root;
  }
  let nodeBin = '';
  const nodeX = path.join(P.node, 'x');
  if (fs.existsSync(nodeX)) {
    const root = firstSubdir(nodeX, /^node-/i);
    nodeBin = isWin ? root : path.join(root, 'bin');
  }
  return { sdkman, avdman, adb, emu, javaHome, nodeBin };
}

function envWithTools() {
  const t = toolPaths();
  const env = { ...process.env };
  if (fs.existsSync(t.javaHome)) {
    env.JAVA_HOME = t.javaHome;
    env.PATH = path.join(t.javaHome, 'bin') + path.delimiter + env.PATH;
  }
  if (fs.existsSync(t.nodeBin)) env.PATH = t.nodeBin + path.delimiter + env.PATH;
  env.PATH = [path.join(P.sdk, 'cmdline-tools', 'latest', 'bin'), path.join(P.sdk, 'platform-tools'), path.join(P.sdk, 'emulator'), env.PATH].join(path.delimiter);
  return env;
}

function run(cmd, args, opts = {}) {
  return new Promise((resolve) => {
    const env = envWithTools();
    const p = spawn(cmd, args, { env, cwd: opts.cwd, shell: process.platform === 'win32', stdio: ['pipe', 'pipe', 'pipe'] });
    if (opts.input) p.stdin.write(opts.input);
    p.stdin.end(); // ferme stdin : indispensable pour sdkmanager --licenses / avdmanager
    let out = '';
    let settled = false;
    let timer = null;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve(result);
    };
    const onData = (d) => {
      out += d.toString();
      if (opts.onData) opts.onData(d.toString());
    };
    p.stdout.on('data', onData);
    p.stderr.on('data', onData);
    p.on('close', (code) => finish({ code, out }));
    p.on('error', (e) => finish({ code: -1, out: String(e) }));
    if (Number.isFinite(opts.timeout) && opts.timeout > 0) {
      timer = setTimeout(() => {
        out += `\nCommand timed out after ${opts.timeout} ms: ${cmd}`;
        try {
          if (process.platform === 'win32' && p.pid) {
            execFileSync('taskkill', ['/PID', String(Math.trunc(p.pid)), '/T', '/F'], { stdio: 'ignore' });
          } else {
            p.kill('SIGTERM');
          }
        } catch { try { p.kill('SIGTERM'); } catch {} }
        const forceTimer = setTimeout(() => {
          if (p.exitCode === null) { try { p.kill('SIGKILL'); } catch {} }
        }, 1000);
        if (typeof forceTimer.unref === 'function') forceTimer.unref();
        finish({ code: -2, out });
      }, opts.timeout);
    }
  });
}

// Remplace node-pty par un stub (module natif inutile pour l'émulateur, qui plante
// le serveur au démarrage s'il n'est pas compilé — compilation impossible sans Xcode CLT).
function stubNodePty(dir) {
  const nm = path.join(dir, 'node_modules', 'node-pty');
  try {
    if (!fs.existsSync(path.join(nm, 'lib', 'index.js'))) return; // absent : rien à faire
    fs.rmSync(nm, { recursive: true, force: true });
    fs.mkdirSync(nm, { recursive: true });
    fs.writeFileSync(path.join(nm, 'package.json'), JSON.stringify({ name: 'node-pty', version: '0.0.0-stub', main: 'index.js' }));
    fs.writeFileSync(path.join(nm, 'index.js'), "module.exports = { spawn: function () { throw new Error('node-pty non compilé : non nécessaire pour l\\'émulateur (adb en TCP).'); } };\n");
  } catch {}
}

// Télécharge (si besoin) JDK, Node, outils Android, image, AVD, ws-scrcpy.
// opts: { api, imageType: 'google_apis_playstore'|'google_apis'|'default', imageArch, ramMB, log(msg), progress(pct, msg) }
let installEnCours = false;
async function install(opts) {
  if (installEnCours) throw new Error('Une installation est déjà en cours — patientez.');
  installEnCours = true;
  try {
    return await installInterne(opts);
  } finally {
    installEnCours = false;
  }
}

async function installInterne(opts) {
  ensureDirs();
  const U = urls();
  const log = opts.log || (() => {});
  const dl = async (url, dest, name) => {
    if (fs.existsSync(dest) && fs.statSync(dest).size > 0) { log(`⏭ ${name} déjà téléchargé`); return; }
    log(`⬇ ${name} ...`);
    await download(url, dest, ({ done, total }) => {
      if (opts.progress && total) opts.progress(null, `${name} : ${(done / 1e6).toFixed(0)} / ${(total / 1e6).toFixed(0)} Mo`);
    });
    log(`✔ ${name} téléchargé`);
  };

  // 1. JDK 17
  const jdkArchive = path.join(P.root, 'jdk.dl');
  await dl(U.jdk, jdkArchive, 'Java 17 (JDK)');
  if (!fs.existsSync(path.join(P.jdk, 'x'))) {
    log('📦 Extraction du JDK ...');
    fs.mkdirSync(path.join(P.jdk, 'x'), { recursive: true });
    extract(jdkArchive, path.join(P.jdk, 'x'));
  }

  // 2. Node.js
  const nodeArchive = path.join(P.root, 'node.dl');
  await dl(U.node, nodeArchive, 'Node.js 20');
  if (!fs.existsSync(path.join(P.node, 'x'))) {
    log('📦 Extraction de Node.js ...');
    fs.mkdirSync(path.join(P.node, 'x'), { recursive: true });
    extract(nodeArchive, path.join(P.node, 'x'));
  }

  // 3. Outils Android
  const toolsArchive = path.join(P.root, 'tools.zip');
  await dl(U.tools, toolsArchive, 'Outils Android (Google)');
  const ctLatest = path.join(P.sdk, 'cmdline-tools', 'latest');
  if (!fs.existsSync(ctLatest)) {
    log('📦 Extraction des outils Android ...');
    const tmp = path.join(P.sdk, 'cmdline-tools-tmp');
    extract(toolsArchive, tmp);
    // renameSync ne crée pas le dossier parent : il faut l'assurer explicitement
    fs.mkdirSync(path.dirname(ctLatest), { recursive: true });
    fs.renameSync(path.join(tmp, 'cmdline-tools'), ctLatest);
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
    if (process.platform !== 'win32') {
      try { execFileSync('chmod', ['-R', '+x', path.join(P.sdk, 'cmdline-tools')]); } catch {}
    }
  }

  const { sdkman, avdman } = toolPaths();

  // 4. Licences
  log('📜 Acceptation des licences Google ...');
  await run(sdkman, ['--sdk_root=' + P.sdk, '--licenses'], {
    onData: () => {},
    input: 'y\n'.repeat(40),
  });

  // 5. Paquets : platform-tools, emulator, image système choisie.
  //    Le canal demandé par l'utilisateur est tenté EN PREMIER (choix « sans Google » respecté).
  //    Repli sur les autres canaux uniquement si l'image demandée n'existe pas pour cet API/arch.
  //    Note : les vieilles images AOSP (android-28/29) avaient un encodeur H.264 cassé → écran blanc,
  //    mais elles sont de toute façon indisponibles (min API 30) ; à partir d'API 30 l'AOSP arm64 encode correctement.
  const channels = [...new Set([opts.imageType, 'google_apis', 'google_apis_playstore', 'default'])];
  let pkg = null;
  for (const ch of channels) {
    const cand = `system-images;android-${opts.api};${ch};${opts.imageArch}`;
    log(`⬇ Installation de l'image ${cand} (plusieurs Go, patience ...) ...`);
    const r = await run(sdkman, ['--sdk_root=' + P.sdk, 'platform-tools', 'emulator', cand], { onData: (s) => { const l = s.trim(); if (l) log('   ' + l.split('\n').pop()); } });
    if (r.code === 0) { pkg = cand; break; }
    log(`⚠ ${cand} indisponible pour cet appareil, essai du canal suivant ...`);
  }
  if (!pkg) throw new Error(`Aucune image système disponible pour API ${opts.api} / ${opts.imageArch}`);
  if (process.platform !== 'win32') {
    try { execFileSync('chmod', ['-R', '+x', path.join(P.sdk, 'emulator')]); } catch {}
    try { execFileSync('chmod', ['-R', '+x', path.join(P.sdk, 'platform-tools')]); } catch {}
  }

  // 6. Création de l'AVD.
  //    Si l'AVD existe déjà mais avec un AUTRE canal d'image (ex. google_apis alors que
  //    l'utilisateur demande « sans Google »), on le recrée avec --force pour que le choix soit réel.
  const avdName = `droidweb${opts.api}`;
  const avdIni = path.join(P.avdHome, avdName + '.ini');
  const cfgPath = path.join(P.avdHome, avdName + '.avd', 'config.ini');
  const wantedChannel = pkg.split(';')[2]; // system-images;android-X;CHANNEL;arch
  let avdChannel = null;
  if (fs.existsSync(cfgPath)) {
    const m = fs.readFileSync(cfgPath, 'utf8').match(/image\.sysdir\.1\s*=\s*system-images\/android-\d+\/([^/]+)\//);
    avdChannel = m ? m[1] : null;
  }
  if (!fs.existsSync(avdIni) || (avdChannel && avdChannel !== wantedChannel)) {
    if (avdChannel && avdChannel !== wantedChannel) log(`♻️ L'appareil « ${avdName} » existe en « ${avdChannel} » : recréation en « ${wantedChannel} » (votre choix actuel) ...`);
    else log(`📱 Création de l'appareil virtuel « ${avdName} » ...`);
    const r2 = await run(avdman, ['create', 'avd', '-n', avdName, '-k', pkg, '-d', 'pixel', '--force'], { input: 'no\n' });
    if (r2.code !== 0 && !fs.existsSync(avdIni)) throw new Error('Échec avdmanager : ' + r2.out.slice(-500));
  }
  const cfg = cfgPath;
  if (fs.existsSync(cfg)) {
    let c = fs.readFileSync(cfg, 'utf8');
    const ram = `hw.ramSize=${opts.ramMB || 3072}`;
    if (/^hw\.ramSize=/m.test(c)) c = c.replace(/^hw\.ramSize=.*/m, ram);
    else c += '\n' + ram + '\n';
    fs.writeFileSync(cfg, c);
  }

  // 7. ws-scrcpy (interface web)
  const wsZip = path.join(P.root, 'wss.zip');
  await dl(U.ws, wsZip, 'ws-scrcpy (interface web)');
  if (!fs.existsSync(P.ws)) {
    log('📦 Extraction de ws-scrcpy ...');
    const tmp = path.join(P.root, 'wss-tmp');
    extract(wsZip, tmp);
    fs.mkdirSync(P.root, { recursive: true });
    fs.renameSync(path.join(tmp, 'ws-scrcpy-master'), P.ws);
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
  }
  // Patchs DroidWeb embarqués (qualité vidéo en URL + sécurité token) appliqués sur ws-scrcpy
  try {
    const patchRoot = path.join(__dirname, '..', '..', 'assets', 'ws-scrcpy-patch');
    if (fs.existsSync(patchRoot)) {
      const walk = (dir) => {
        for (const f of fs.readdirSync(dir)) {
          const full = path.join(dir, f);
          if (fs.statSync(full).isDirectory()) { walk(full); continue; }
          const rel = path.relative(patchRoot, full);
          const dst = path.join(P.ws, rel);
          fs.mkdirSync(path.dirname(dst), { recursive: true });
          fs.copyFileSync(full, dst);
        }
      };
      walk(patchRoot);
      log('🔧 Patchs DroidWeb appliqués à ws-scrcpy (sécurité token + réglages qualité).');
    }
  } catch (e) { log('⚠ Patch ws-scrcpy: ' + e.message); }
  if (!fs.existsSync(path.join(P.ws, 'node_modules'))) {
    log('📦 Installation des composants web (quelques minutes) ...');
    const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
    const npmBin = path.join(toolPaths().nodeBin, npmCmd);
    // --ignore-scripts : saute le postinstall de ws-scrcpy (setup-appium, qui
    // relance un npm interne -> bug « Tracker idealTree already exists ») et le
    // build natif de node-pty (inutile pour un émulateur, échoue sans Xcode CLT).
    const npmArgs = ['install', '--no-audit', '--no-fund', '--legacy-peer-deps', '--ignore-scripts'];
    let r3 = await run(npmBin, npmArgs, { cwd: P.ws, onData: (s) => { const l = s.trim(); if (l) log('   ' + l.split('\n').pop()); } });
    if (r3.code !== 0) {
      // Remède au bug npm « Tracker idealTree already exists » et états sales :
      // on nettoie node_modules + lockfile et on réessaie une fois.
      log('⚠ npm install a échoué (' + r3.out.slice(-200).replace(/\n/g, ' ') + ') — nettoyage et nouvel essai ...');
      try { fs.rmSync(path.join(P.ws, 'node_modules'), { recursive: true, force: true }); } catch {}
      try { fs.rmSync(path.join(P.ws, 'package-lock.json'), { force: true }); } catch {}
      r3 = await run(npmBin, npmArgs, { cwd: P.ws, onData: (s) => { const l = s.trim(); if (l) log('   ' + l.split('\n').pop()); } });
      if (r3.code !== 0) throw new Error('npm install a échoué : ' + r3.out.slice(-500));
    }
  }
  // node-pty (shell USB, inutile pour l'émulateur) est un module natif : sans Xcode CLT
  // son build échoue et le serveur ws-scrcpy plante au démarrage. On le remplace par un stub.
  stubNodePty(P.ws);

  // Build des assets web une seule fois (ws-scrcpy utilise le script « dist »)
  try {
    const pkgJson = JSON.parse(fs.readFileSync(path.join(P.ws, 'package.json'), 'utf8'));
    const buildScript = (pkgJson.scripts && (pkgJson.scripts.dist || pkgJson.scripts.build)) ? (pkgJson.scripts.dist ? 'dist' : 'build') : null;
    if (buildScript && !fs.existsSync(path.join(P.ws, 'dist', 'index.js'))) {
      log('🔧 Compilation des assets web (une seule fois, quelques minutes) ...');
      const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
      const r4 = await run(path.join(toolPaths().nodeBin, npmCmd), ['run', buildScript], { cwd: P.ws, onData: (s) => { const l = s.trim(); if (l) log('   ' + l.split('\n').pop()); } });
      if (r4.code !== 0) log('⚠ build web a échoué (' + r4.out.slice(-200).replace(/\n/g, ' ') + ') — le serveur le refera au démarrage.');
    }
  } catch {}

  saveState({ avd: avdName, api: opts.api, imageType: opts.imageType, imageArch: opts.imageArch, pkg, installedAt: new Date().toISOString() });

  // 🧹 Nettoyage : supprime les archives d'installation téléchargées (elles ne servent plus,
  //    tout est extrait) pour ne pas occuper ~2-3 Go inutilement.
  try {
    let freed = 0;
    for (const f of ['jdk.dl', 'node.dl', 'tools.zip', 'wss.zip', 'wss-tmp', 'tools.dl']) {
      const fp = path.join(P.root, f);
      try { if (fs.existsSync(fp)) { const st = fs.statSync(fp); freed += st.isDirectory() ? 0 : st.size; fs.rmSync(fp, { recursive: true, force: true }); } } catch {}
    }
    if (freed > 1e6) log('🧹 Archives d\'installation supprimées : ' + (freed / 1e9).toFixed(1) + ' Go libérés.');
  } catch {}

  log('✅ Installation terminée !');
  return { avd: avdName, pkg };
}

// Télécharge et retourne les chemins d'APK d'alternatives (Aurora Store, F-Droid).
const ALT_SOURCES = {
  fdroid: ['https://f-droid.org/F-Droid.apk'],
  aurora: [
    'https://gitlab.com/AuroraOSS/AuroraStore/-/releases/permalink/latest/downloads/AuroraStore.apk',
    'https://auroraoss.com/AuroraStore.apk',
  ],
};
async function fetchAlternative(kind, log = () => {}) {
  ensureDirs();
  const dest = path.join(P.apks, kind === 'fdroid' ? 'F-Droid.apk' : 'AuroraStore.apk');
  if (fs.existsSync(dest) && fs.statSync(dest).size > 100000) return dest;
  for (const url of ALT_SOURCES[kind] || []) {
    try {
      log(`⬇ ${kind} depuis ${url} ...`);
      await download(url, dest);
      if (fs.statSync(dest).size > 100000) return dest;
    } catch (e) { log(`⚠ ${url} a échoué (${e.message})`); }
  }
  throw new Error(`Impossible de télécharger ${kind}`);
}

module.exports = { install, fetchAlternative, toolPaths, envWithTools, run, urls };
