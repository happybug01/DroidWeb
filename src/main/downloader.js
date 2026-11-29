'use strict';
// Téléchargement HTTP(S) avec suivi de progression + extraction zip/tar.gz.
const https = require('https');
const http = require('http');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

function download(url, dest, onProgress) {
  return new Promise((resolve, reject) => {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    const file = fs.createWriteStream(dest);
    let total = 0;
    const get = (u) => {
      const mod = u.startsWith('https') ? https : http;
      const req = mod.get(u, { headers: { 'User-Agent': 'DroidWeb/1.0' } }, (res) => {
        if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
          res.resume();
          const next = new URL(res.headers.location, u).toString();
          get(next);
          return;
        }
        if (res.statusCode !== 200) {
          file.close();
          fs.unlink(dest, () => {});
          reject(new Error(`HTTP ${res.statusCode} pour ${u}`));
          return;
        }
        total = parseInt(res.headers['content-length'] || '0', 10);
        let done = 0;
        res.on('data', (chunk) => {
          done += chunk.length;
          if (onProgress) onProgress({ done, total, url: u });
        });
        res.pipe(file);
        file.on('finish', () => file.close(() => resolve(dest)));
      });
      req.on('error', (e) => { file.close(); fs.unlink(dest, () => {}); reject(e); });
      req.setTimeout(120000, () => req.destroy(new Error('Délai dépassé')));
    };
    get(url);
  });
}

function extract(archive, destDir, opts = {}) {
  fs.mkdirSync(destDir, { recursive: true });
  const platform = process.platform;
  if (archive.endsWith('.zip')) {
    if (platform === 'win32') {
      const ps = `Expand-Archive -LiteralPath '${archive.replace(/'/g, "''")}' -DestinationPath '${destDir.replace(/'/g, "''")}' -Force`;
      execFileSync('powershell', ['-NoProfile', '-Command', ps], { stdio: 'inherit' });
    } else {
      execFileSync('unzip', ['-q', '-o', archive, '-d', destDir], { stdio: 'inherit' });
    }
  } else {
    // tar.gz / tgz
    execFileSync('tar', ['-xzf', archive, '-C', destDir], { stdio: 'inherit' });
  }
  return destDir;
}

// Trouve le premier dossier racine extrait (ex: jdk-17.jdk) pour éviter les surprises de nommage.
function firstSubdir(dir, pattern) {
  const entries = fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory());
  const hit = entries.find((e) => !pattern || e.name.match(pattern));
  return hit ? path.join(dir, hit.name) : dir;
}

module.exports = { download, extract, firstSubdir };
