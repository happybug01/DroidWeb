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
};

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

module.exports = { P, ensureDirs, loadState, saveState, ROOT };
