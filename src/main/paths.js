'use strict';
// Chemins centraux de DroidWeb. Tout vit dans ~/DroidWeb (ou %LOCALAPPDATA% equivalent).
const os = require('os');
const path = require('path');
const fs = require('fs');

const ROOT = path.join(os.homedir(), 'DroidWeb');

const P = {
  root: ROOT,
  sdk: path.join(ROOT, 'android-sdk'),
  jdk: path.join(ROOT, 'jdk'),
  node: path.join(ROOT, 'node'),
  ws: path.join(ROOT, 'ws-scrcpy'),
  apks: path.join(ROOT, 'apks'),
  logs: path.join(ROOT, 'logs'),
  state: path.join(ROOT, 'state.json'),
  welcome: path.join(ROOT, 'bienvenue.html'),
  avdHome: path.join(os.homedir(), '.android', 'avd'),
  port: 8000,
  portalPort: 8001,
  certs: path.join(ROOT, 'certs'),
};

function pairToken() {
  const s = loadState();
  if (s.pairToken) return s.pairToken;
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let t = '';
  for (let i = 0; i < 10; i++) t += chars[Math.floor(Math.random() * chars.length)];
  saveState({ pairToken: t });
  return t;
}

function certFingerprint() {
  // Empreinte de pinning au format OkHttp : sha256/<base64(SHA-256(SPKI DER))> —
  // c'est le hash de la CLÉ PUBLIQUE (SubjectPublicKeyInfo), PAS du certificat entier.
  // OkHttp CertificatePinner exige exactement ce format, sinon "Certificate pinning failure".
  try {
    const crypto = require('crypto');
    const pem = fs.readFileSync(path.join(P.certs, 'cert.pem'), 'utf8');
    const spki = new crypto.X509Certificate(pem).publicKey.export({ format: 'der', type: 'spki' });
    return 'sha256/' + crypto.createHash('sha256').update(spki).digest('base64');
  } catch {
    // Repli openssl (macOS/Linux) si crypto.X509Certificate indisponible
    try {
      const { execSync } = require('child_process');
      const out = execSync(`openssl x509 -in "${path.join(P.certs, 'cert.pem')}" -pubkey -noout | openssl pkey -pubin -outform DER | openssl dgst -sha256 -binary | openssl base64`, { encoding: 'utf8' });
      return 'sha256/' + out.trim();
    } catch { return null; }
  }
}

function ensureDirs() {
  for (const d of [P.root, P.sdk, P.apks, P.logs, P.avdHome]) {
    fs.mkdirSync(d, { recursive: true });
  }
}

function loadState() {
  try { return JSON.parse(fs.readFileSync(P.state, 'utf8')); } catch { return {}; }
}
function saveState(patch) {
  const s = { ...loadState(), ...patch };
  fs.writeFileSync(P.state, JSON.stringify(s, null, 2));
  return s;
}

module.exports = { P, ensureDirs, loadState, saveState, ROOT, pairToken, certFingerprint };
