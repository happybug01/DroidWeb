'use strict';
// Gestionnaire d'APK : dépôt de fichiers .apk, installation via adb,
// liste des applis installées (avec libellé), lancement, désinstallation.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { P, ensureDirs } = require('./paths');
const { adb } = require('./emulatorControl');
const { toolPaths } = require('./installer');

function listLocalApks() {
  ensureDirs();
  return fs.readdirSync(P.apks)
    .filter((f) => f.toLowerCase().endsWith('.apk'))
    .map((f) => {
      const st = fs.statSync(path.join(P.apks, f));
      return { name: f, size: st.size, path: path.join(P.apks, f) };
    });
}

async function addApk(srcPath) {
  ensureDirs();
  const dest = path.join(P.apks, path.basename(srcPath));
  fs.copyFileSync(srcPath, dest);
  let installed = false;
  try {
    const out = await adb(['install', '-r', dest]);
    installed = /Success/.test(out);
  } catch { installed = false; }
  return { name: path.basename(dest), path: dest, installedNow: installed };
}

function resolveLocalApk(name, options = {}) {
  if (typeof name !== 'string' || !name || name.includes('\0') ||
      path.basename(name) !== name || path.win32.basename(name) !== name || path.extname(name).toLowerCase() !== '.apk') {
    throw new Error('Nom APK invalide');
  }
  ensureDirs();
  const root = fs.realpathSync(P.apks);
  const candidate = path.join(root, name);
  let resolved;
  try { resolved = fs.realpathSync(candidate); }
  catch (e) { if (options.allowMissing && e.code === 'ENOENT') return null; throw e; }
  const rel = path.relative(root, resolved);
  if (!rel || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel) || !fs.statSync(resolved).isFile()) {
    throw new Error('APK hors du dossier autorisé');
  }
  return resolved;
}

function removeLocalApk(name) {
  const resolved = resolveLocalApk(name, { allowMissing: true });
  if (resolved) fs.unlinkSync(path.join(fs.realpathSync(P.apks), name));
  return true;
}

function aapt() {
  // aapt des build-tools du SDK (installé avec platform-tools/emulator via sdkmanager ? non : build-tools séparé)
  const bt = path.join(P.sdk, 'build-tools');
  if (fs.existsSync(bt)) {
    const vers = fs.readdirSync(bt).sort().reverse();
    for (const v of vers) {
      const a = path.join(bt, v, process.platform === 'win32' ? 'aapt.exe' : 'aapt');
      if (fs.existsSync(a)) return a;
    }
  }
  return null;
}

function labelFromApk(apkPath) {
  const a = aapt();
  if (!a) return null;
  try {
    const out = execFileSync(a, ['dump', 'badging', apkPath], { encoding: 'utf8', timeout: 20000 });
    const mFr = out.match(/application-label-'fr[^']*':'([^']*)'/);
    const mEn = out.match(/application-label:'([^']*)'/);
    const icon = out.match(/application-icon-\d+:'([^']*)'/);
    return { label: (mFr || mEn || [])[1] || null, icon: icon ? icon[1] : null };
  } catch { return null; }
}

async function listInstalledApps() {
  const out = await adb(['shell', 'pm', 'list', 'packages', '-3']);
  const pkgs = out.split('\n').map((l) => l.replace(/^package:/, '').trim()).filter(Boolean);
  const apps = [];
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'droidweb-apk-'));
  for (const pkg of pkgs) {
    let label = pkg;
    try {
      const p = await adb(['shell', 'pm', 'path', pkg]);
      const m = p.match(/package:(\S+\.apk)/);
      if (m) {
        const local = path.join(tmp, pkg + '.apk');
        await adb(['pull', m[1], local]);
        const info = labelFromApk(local);
        if (info && info.label) label = info.label;
        try { fs.unlinkSync(local); } catch {}
      }
    } catch {}
    apps.push({ package: pkg, label });
  }
  try { fs.rmdirSync(tmp); } catch {}
  return apps.sort((a, b) => a.label.localeCompare(b.label));
}

async function launchApp(pkg) {
  const out = await adb(['shell', 'monkey', '-p', pkg, '-c', 'android.intent.category.LAUNCHER', '1']);
  return /Events injected/.test(out) || /Launch/.test(out) || true;
}

async function uninstallApp(pkg) {
  const out = await adb(['uninstall', pkg]);
  return /Success/.test(out);
}

async function installClientApk(apkPath) {
  if (!fs.existsSync(apkPath)) throw new Error('APK client introuvable : ' + apkPath);
  const out = await adb(['install', '-r', apkPath]);
  if (!/Success/.test(out)) throw new Error('Installation refusée : ' + out.trim());
  return true;
}

module.exports = { listLocalApks, addApk, resolveLocalApk, removeLocalApk, listInstalledApps, launchApp, uninstallApp, installClientApk, labelFromApk };
