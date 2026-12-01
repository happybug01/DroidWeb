'use strict';
// Mise à jour intégrée : interroge la dernière release GitHub, télécharge le bon
// binaire pour la plateforme, et le remplace au prochain arrêt (sans retélécharger
// toute l'app depuis le navigateur).
const os = require('os');
const fs = require('fs');
const path = require('path');
const https = require('https');
const { spawn, execSync } = require('child_process');
const { app } = require('electron');
const { P, ensureDirs } = require('./paths');
const { download } = require('./downloader');

const REPO = 'happybug01/DroidWeb';
const API = `https://api.github.com/repos/${REPO}`;

function ghGet(url) {
  return new Promise((resolve, reject) => {
    https.get(url, { headers: { 'User-Agent': 'DroidWeb-Updater', 'Accept': 'application/vnd.github+json' } }, (res) => {
      let data = '';
      res.on('data', (c) => (data += c));
      res.on('end', () => {
        try { resolve(JSON.parse(data)); } catch (e) { reject(new Error('Réponse GitHub invalide (HTTP ' + res.statusCode + ')')); }
      });
    }).on('error', reject);
  });
}

function semverTuple(v) {
  const m = String(v).replace(/^v/, '').split('.').map((x) => parseInt(x, 10) || 0);
  return [m[0] || 0, m[1] || 0, m[2] || 0];
}
function semverGt(a, b) {
  const A = semverTuple(a), B = semverTuple(b);
  for (let i = 0; i < 3; i++) { if (A[i] !== B[i]) return A[i] > B[i]; }
  return false;
}

// Choisit l'asset de la release correspondant à la plateforme courante.
function pickAsset(assets, platform, arch, tag) {
  const isArm = arch === 'arm64';
  const t = tag.replace(/^v/, '');
  const has = (a, ...subs) => subs.every((s) => a.name.includes(s));
  if (platform === 'darwin') {
    return assets.find((a) => a.name.endsWith('.zip') && has(a, isArm ? 'arm64-mac' : '-mac.zip') && (isArm || !a.name.includes('arm64')))
        || assets.find((a) => a.name.includes(isArm ? 'arm64' : 'mac') && a.name.endsWith('.zip'));
  }
  if (platform === 'win32') {
    // préfère l'exécutable portable (fichier unique, remplaçable)
    const exe = assets.find((a) => a.name.endsWith('.exe') && (isArm ? a.name.includes('arm64') : !a.name.includes('arm64')));
    if (exe) return exe;
    return assets.find((a) => a.name.endsWith('-win.zip') && (isArm ? a.name.includes('arm64') : !a.name.includes('arm64')));
  }
  if (platform === 'linux') {
    return assets.find((a) => a.name.endsWith('.AppImage') && (isArm ? a.name.includes('arm64') : !a.name.includes('arm64')));
  }
  return null;
}

async function check() {
  const current = app ? app.getVersion() : require('../package.json').version;
  const rel = await ghGet(`${API}/releases/latest`);
  const tag = rel.tag_name;
  const asset = pickAsset(rel.assets || [], process.platform, process.arch, tag);
  return {
    current,
    latest: tag,
    name: rel.name,
    notes: rel.body || '',
    releaseUrl: rel.html_url,
    updateAvailable: semverGt(tag, current) && !!asset,
    asset: asset ? { name: asset.name, size: asset.size, url: asset.browser_download_url } : null,
  };
}

// Télécharge l'asset puis programme le remplacement au prochain arrêt.
async function downloadAndApply(info, onProgress) {
  ensureDirs();
  const dir = path.join(P.root, 'update');
  fs.mkdirSync(dir, { recursive: true });
  const dest = path.join(dir, info.asset.name);
  await download(info.asset.url, dest, ({ done, total }) => onProgress && onProgress({ done, total }));

  const execPath = process.execPath; // binaire en cours d'exécution
  const pid = process.pid;

  if (process.platform === 'linux') {
    // AppImage : fichier unique remplaçable
    const neu = dest + '.new';
    fs.copyFileSync(dest, neu);
    fs.chmodSync(neu, 0o755);
    const script = `while kill -0 ${pid} 2>/dev/null; do sleep 1; done; mv -f "${neu}" "${execPath}"; chmod +x "${execPath}"; rm -f "${dest}"; nohup "${execPath}" >/dev/null 2>&1 &`;
    spawn('sh', ['-c', script], { detached: true, stdio: 'ignore' }).unref();
    return { ok: true, mode: 'appimage-swap' };
  }

  if (process.platform === 'win32') {
    // exe portable : on remplace le fichier, via un .bat détaché qui attend la fin du process
    const bat = path.join(dir, 'apply-update.bat');
    fs.writeFileSync(bat, [
      '@echo off',
      `:wait`,
      `tasklist /FI "PID eq ${pid}" 2>nul | find /i "${pid}" >nul`,
      `if %errorlevel%==0 ( timeout /t 1 /nobreak >nul & goto wait )`,
      `move /y "${execPath}" "${execPath}.old" >nul`,
      `move /y "${dest}" "${execPath}" >nul`,
      `del /f /q "${execPath}.old" >nul 2>&1`,
      `start "" "${execPath}"`,
    ].join('\r\n'));
    spawn('cmd', ['/c', bat], { detached: true, stdio: 'ignore', cwd: dir }).unref();
    return { ok: true, mode: 'win-swap' };
  }

  if (process.platform === 'darwin') {
    // zip mac : contient DroidWeb.app — on le dézippe puis on remplace le bundle via un script détaché
    if (execPath.includes('/Volumes/') || execPath.includes('.dmg')) {
      return { ok: false, reason: 'App lancée depuis un DMG : installez-la d\'abord dans /Applications, ou téléchargez la nouvelle version manuellement.', downloadUrl: info.asset.url };
    }
    const appBundle = path.resolve(execPath, '..', '..', '..'); // .../DroidWeb.app
    const staging = path.join(dir, 'staging');
    fs.mkdirSync(staging, { recursive: true });
    execSync(`unzip -q -o "${dest}" -d "${staging}"`);
    const newApp = path.join(staging, 'DroidWeb.app');
    if (!fs.existsSync(path.join(newApp, 'Contents', 'MacOS'))) throw new Error('Le zip téléchargé ne contient pas DroidWeb.app');
    const scriptPath = path.join(dir, 'apply-update.command');
    fs.writeFileSync(scriptPath, [
      '#!/bin/bash',
      `while kill -0 ${pid} 2>/dev/null; do sleep 1; done`,
      `rm -rf "${appBundle}.old"`,
      `mv "${appBundle}" "${appBundle}.old" 2>/dev/null || true`,
      `mv "${newApp}" "${appBundle}"`,
      `rm -rf "${appBundle}.old" "${staging}" "${dest}"`,
      `open "${appBundle}"`,
      '',
    ].join('\n'));
    fs.chmodSync(scriptPath, 0o755);
    spawn('sh', [scriptPath], { detached: true, stdio: 'ignore' }).unref();
    return { ok: true, mode: 'mac-swap', bundle: appBundle };
  }

  return { ok: false, reason: 'Plateforme non gérée' };
}

// Nettoie ~/DroidWeb/update (fichiers de la mise à jour précédente, déjà appliquée)
function cleanupUpdateDir() {
  try {
    const dir = path.join(P.root, 'update');
    if (fs.existsSync(dir)) {
      let freed = 0;
      for (const f of fs.readdirSync(dir)) {
        try { const st = fs.statSync(path.join(dir, f)); freed += st.isDirectory() ? 0 : st.size; fs.rmSync(path.join(dir, f), { recursive: true, force: true }); } catch {}
      }
      if (freed > 0) console.log('[updater] 🧹 ' + (freed / 1e6).toFixed(0) + ' Mo libérés (ancienne mise à jour supprimée)');
    }
  } catch {}
}

module.exports = { check, downloadAndApply, semverGt, pickAsset, REPO, cleanupUpdateDir };
