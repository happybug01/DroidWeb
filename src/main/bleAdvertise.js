'use strict';
// Annonce Bluetooth LE du Mac (peripheral) pour appairer un téléphone SANS QR code.
// Un mini-app Swift (DroidWebBLE.app, CoreBluetooth) annonce le service 0xFE44 avec en
// service data : 'D','W', v3, IP(4), port(2 BE), flags(1: bit0 = relais Internet actif), nom.
// Le mini-app est copié à un chemin FIXE (~/DroidWeb/tools-bin) pour que l'autorisation
// Bluetooth macOS (TCC) reste valable d'un lancement à l'autre.
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { P } = require('./paths');

let child = null;
let lastError = '';

function srcApp() {
  const asar = path.join(process.resourcesPath || '', 'app.asar', 'assets', 'tools', 'DroidWebBLE.app');
  const dev = path.join(__dirname, '..', '..', 'assets', 'tools', 'DroidWebBLE.app');
  if (fs.existsSync(path.join(asar, 'Contents', 'MacOS', 'ble-advertise'))) return asar;
  if (fs.existsSync(path.join(dev, 'Contents', 'MacOS', 'ble-advertise'))) return dev;
  return null;
}

function exePath() {
  return path.join(P.toolsBin, 'DroidWebBLE.app', 'Contents', 'MacOS', 'ble-advertise');
}

// Copie récursive compatible asar (readFileSync/writeFileSync lisent l'asar, cpSync non).
function copyRecursive(src, dst) {
  const st = fs.statSync(src);
  if (st.isDirectory()) {
    fs.mkdirSync(dst, { recursive: true });
    for (const e of fs.readdirSync(src)) copyRecursive(path.join(src, e), path.join(dst, e));
  } else {
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.writeFileSync(dst, fs.readFileSync(src));
    try { fs.chmodSync(dst, st.mode | 0o755); } catch (_) {}
  }
}

// Copie le mini-app vers le chemin fixe si absent. Retourne le chemin de l'exécutable ou null.
function ensureInstalled() {
  if (os.platform() !== 'darwin') return null;
  const src = srcApp();
  if (!src) return null;
  const exe = exePath();
  if (!fs.existsSync(exe)) {
    fs.mkdirSync(P.toolsBin, { recursive: true });
    copyRecursive(src, path.join(P.toolsBin, 'DroidWebBLE.app'));
    try { fs.chmodSync(exe, 0o755); } catch (_) {}
  }
  return exe;
}

function writePayload(o) {
  fs.writeFileSync(P.blePayload, JSON.stringify({
    ip: o.ip || '127.0.0.1', port: o.port || P.portalPort,
    name: o.name || 'DroidWeb', internet: !!o.internet,
  }));
}

function status() {
  return { ok: !!child && !child.killed, platform: os.platform(), payload: P.blePayload, error: lastError || undefined };
}

function start(opts, log) {
  if (child && !child.killed) return status();
  const exe = ensureInstalled();
  if (!exe) return { ok: false, error: 'Bluetooth non disponible sur cette plateforme (macOS uniquement).' };
  try { writePayload(opts || {}); } catch (_) {}
  lastError = '';
  try {
    child = spawn(exe, [P.blePayload], { stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (e) {
    lastError = String(e.message || e);
    child = null;
    return { ok: false, error: 'lancement impossible : ' + lastError };
  }
  child.stdout.on('data', (d) => log && log('🔵 BLE ' + String(d).trim()));
  child.stderr.on('data', (d) => {
    const t = String(d).trim();
    if (t) { lastError = t; log && log('🔵 BLE ' + t); }
  });
  child.on('error', (e) => { lastError = String(e.message || e); child = null; });
  child.on('exit', (code) => { child = null; if (code) lastError = 'process BLE terminé (code ' + code + ')'; log && log(`🔵 Annonce Bluetooth arrêtée (code ${code})`); });
  log && log('🔵 Annonce Bluetooth démarrée — ouvrez « Appairer par Bluetooth » sur le téléphone à côté du Mac.');
  return { ok: true, ...status() };
}

function stop(log) {
  if (child) { try { child.kill('SIGTERM'); } catch (_) {} child = null; }
  log && log('🔵 Annonce Bluetooth arrêtée.');
  return status();
}

// Met à jour le payload (IP / relais Internet) sans relancer le process (le binaire relit le fichier).
function refresh(opts) {
  try { writePayload(opts); } catch (_) {}
}

module.exports = { start, stop, status, refresh, ensureInstalled };
