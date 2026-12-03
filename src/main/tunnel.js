'use strict';
// Tunnel Internet gratuit via Cloudflare (quick tunnel trycloudflare.com, SANS compte).
// L'app desktop expose le portail (127.0.0.1:8002, HTTP loopback) à Internet :
// le téléphone se connecte depuis la 4G/5G avec un VRAI certificat TLS (Cloudflare),
// donc plus de certificat auto-signé ni d'erreur de pinning en mode Internet.
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn, execFileSync } = require('child_process');
const { P, loadState, saveState } = require('./paths');

// On résout le vrai tag de la derniere release via l'API GitHub
// (releases/download/latest/... n'existe pas -> 404)
function resolveLatestCfVersion() {
  try {
    const out = execFileSync('curl', ['-sfL', '--max-time', '20', 'https://api.github.com/repos/cloudflare/cloudflared/releases/latest'], { encoding: 'utf8' });
    const m = out.match(/"tag_name"\s*:\s*"([^"]+)"/);
    if (m) return m[1];
  } catch {}
  return '2025.11.1'; // repli sur une version récente connue
}

function cfAsset() {
  const p = process.platform, a = process.arch;
  if (p === 'darwin') return a === 'arm64' ? 'cloudflared-darwin-arm64.tgz' : 'cloudflared-darwin-amd64.tgz';
  if (p === 'linux') return a === 'arm64' ? 'cloudflared-linux-arm64' : 'cloudflared-linux-amd64';
  if (p === 'win32') return 'cloudflared-windows-amd64.exe';
  return null;
}

function cfBin() { return path.join(P.root, 'tools-bin', 'cloudflared'); }

async function ensureCloudflared(log = () => {}, force = false) {
  const bin = cfBin();
  if (fs.existsSync(bin) && !force) return bin;
  if (force && fs.existsSync(bin)) { try { fs.unlinkSync(bin); } catch {} log('♻️ cloudflared re-téléchargé (l\'ancien semblait poser problème).'); }
  const asset = cfAsset();
  if (!asset) throw new Error('cloudflared non supporté sur cette plateforme/architecture.');
  const dir = path.dirname(bin);
  fs.mkdirSync(dir, { recursive: true });
  const url = `https://github.com/cloudflare/cloudflared/releases/download/${resolveLatestCfVersion()}/${asset}`;
  const dl = path.join(dir, asset);
  log(`⬇ Téléchargement de cloudflared (${asset}) ...`);
  execFileSync('curl', ['-fL', '--retry', '3', '--max-time', '120', '-o', dl, url]);
  if (asset.endsWith('.tgz')) {
    execFileSync('tar', ['-xzf', dl, '-C', dir]);
    try { fs.unlinkSync(dl); } catch {}
  } else {
    fs.renameSync(dl, bin);
  }
  if (process.platform !== 'win32') { try { execFileSync('chmod', ['+x', bin]); } catch {} }
  if (!fs.existsSync(bin)) throw new Error('cloudflared introuvable après extraction.');
  return bin;
}

// Vérifie que l'origine du tunnel (portail loopback 8002) répond ; démarre le portail si besoin.
async function ensureOriginUp(log = () => {}) {
  const http = require('http');
  const alive = await new Promise((resolve) => {
    const req = http.get('http://127.0.0.1:8002/healthz', (res) => { res.resume(); resolve(res.statusCode === 200); });
    req.on('error', () => resolve(false));
    req.setTimeout(2000, () => { req.destroy(); resolve(false); });
  });
  if (alive) return;
  log('🌐 Le portail local ne répondait pas — démarrage…');
  try { await require('./webPortal').start(); } catch (e) { log('⚠ portail: ' + e.message); }
}

let proc = null;

async function startOnce(log = () => {}, forceRedownload = false) {
  const st = loadState();
  if (st.tunnelUrl && proc) return st.tunnelUrl;
  await ensureOriginUp(log);
  const bin = await ensureCloudflared(log, forceRedownload);
  // Origine = portail en HTTP loopback (127.0.0.1:8002) ; Cloudflare fournit le TLS public.
  // --protocol http2 = TCP 443 (passe partout) ; QUIC/UDP 2053 est souvent bloque par les box
  proc = spawn(bin, ['tunnel', '--url', 'http://127.0.0.1:8002', '--no-autoupdate', '--protocol', 'http2'], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return new Promise((resolve, reject) => {
    let buf = '';
    let done = false;
    const timer = setTimeout(() => {
      if (!done) { done = true; try { proc && proc.kill(); } catch {} reject(new Error('Timeout tunnel Cloudflare (45 s) — vérifiez votre connexion Internet, puis réessayez.')); }
    }, 45000);
    const onData = (d) => {
      if (done) return;
      buf += d.toString();
      const m = buf.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/i);
      if (m) {
        done = true;
        clearTimeout(timer);
        const url = m[0];
        saveState({ tunnelUrl: url, tunnelSince: new Date().toISOString() });
        log(`🌍 Tunnel Internet actif : ${url}`);
        resolve(url);
      }
    };
    proc.stdout.on('data', onData);
    proc.stderr.on('data', onData);
    proc.on('error', (e) => { if (!done) { done = true; clearTimeout(timer); reject(e); } });
    proc.on('exit', (code) => {
      clearTimeout(timer);
      proc = null;
      saveState({ tunnelUrl: null });
      if (!done) { done = true; reject(new Error(`cloudflared s'est arrêté immédiatement (code ${code}) — réessayez.`)); }
      else if (code && code !== 0) log(`⚠ cloudflared s'est arrêté (code ${code}).`);
    });
  });
}

async function start(log = () => {}) {
  let lastErr = null;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      // Essai 1 : tel quel. Essais 2-3 : on re-télécharge cloudflared (binaire peut être vieux/corrompu).
      return await startOnce(log, attempt >= 2);
    } catch (e) {
      lastErr = e;
      log(`⚠ tentative ${attempt}/3 échouée (${e.message})`);
      try { proc && proc.kill(); } catch {}
      proc = null;
      saveState({ tunnelUrl: null });
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
  throw lastErr || new Error('Échec du tunnel Cloudflare après 3 tentatives.');
}

function stop() {
  try { proc && proc.kill(); } catch {}
  proc = null;
  saveState({ tunnelUrl: null });
}

function status() {
  const st = loadState();
  return { url: (proc && st.tunnelUrl) ? st.tunnelUrl : null, active: !!(proc && st.tunnelUrl) };
}

module.exports = { start, stop, status };
