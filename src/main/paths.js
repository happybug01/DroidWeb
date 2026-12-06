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
  toolsBin: path.join(ROOT, 'tools-bin'),
  blePayload: path.join(ROOT, 'ble-payload.json'),
};

// ---------- Appareils appairés (clé persistante, comme un appairage Bluetooth) ----------
// state.json -> pairedDevices: { deviceId: { key, name, since, lastSeen } }
function cryptoRand(n = 32) {
  return require('crypto').randomBytes(n).toString('base64url');
}
function pairedDevices() {
  const st = loadState();
  return st.pairedDevices || {};
}
function issueDevice(name = 'Appareil') {
  const st = loadState();
  const devices = st.pairedDevices || {};
  const deviceId = cryptoRand(12);
  const key = cryptoRand(32);
  devices[deviceId] = { key, name, since: new Date().toISOString(), lastSeen: null };
  saveState({ pairedDevices: devices });
  return { deviceId, key, name };
}
function verifyDeviceAuth(deviceId, ts, hmac) {
  // HMAC-SHA256(key, "droidweb-v1:"+deviceId+":"+ts), fenêtre 120 s
  const d = pairedDevices()[deviceId];
  if (!d) return null;
  const t = parseInt(ts || '0', 10);
  if (!t || Math.abs(Date.now() - t) > 120000) return null;
  const crypto = require('crypto');
  const expect = crypto.createHmac('sha256', d.key).update(`droidweb-v1:${deviceId}:${t}`).digest('base64url');
  if (expect !== hmac) return null;
  d.lastSeen = new Date().toISOString();
  saveState({ pairedDevices: pairedDevices() });
  return d;
}
function forgetDevice(deviceId) {
  const st = loadState();
  const devices = st.pairedDevices || {};
  delete devices[deviceId];
  saveState({ pairedDevices: devices });
}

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
  fs.mkdirSync(P.root, { recursive: true, mode: 0o700 });
  if (process.platform !== 'win32') fs.chmodSync(P.root, 0o700);
  for (const d of [P.sdk, P.apks, P.logs, P.avdHome]) {
    fs.mkdirSync(d, { recursive: true });
  }
}

function loadState() {
  try { return JSON.parse(fs.readFileSync(P.state, 'utf8')); } catch { return {}; }
}
function saveState(patch) {
  const s = { ...loadState(), ...patch };
  fs.mkdirSync(P.root, { recursive: true, mode: 0o700 });
  if (process.platform !== 'win32') fs.chmodSync(P.root, 0o700);
  fs.writeFileSync(P.state, JSON.stringify(s, null, 2), { mode: 0o600 });
  if (process.platform !== 'win32') fs.chmodSync(P.state, 0o600);
  return s;
}

module.exports = { P, ensureDirs, loadState, saveState, ROOT, pairToken, certFingerprint, pairedDevices, issueDevice, verifyDeviceAuth, forgetDevice };
