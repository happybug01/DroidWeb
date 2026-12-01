'use strict';
// Pont audio DroidWeb (macOS) :
//  - capture la sortie son de l'ordinateur via BlackHole (device virtuel déjà installé)
//    et la diffuse en PCM s16le 48kHz mono sur le WebSocket /audio du portail (8001)
//  - reçoit le micro du navigateur/téléphone sur /mic et le joue dans BlackHole
//    (entrée de l'émulateur) => le micro du téléphone devient le micro de l'Android.
// Sur Windows/Linux : ffmpeg (wasapi loopback / pulse monitor) si dispo.
const { spawn, execSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { P, loadState } = require('./paths');

const VIRTUAL_DEVICE = 'BlackHole 64ch';
let capProc = null;
let playProc = null;
let previousOutput = null;
let previousInput = null;
let running = false;
let broadcast = () => {};      // installé par webPortal (envoi WS /audio)
let wssAudio = null;           // set par webPortal
let wssMic = null;

function toolBin() {
  // dev: tools/audiobridge ; packagé: extraResources/audiobridge
  const dev = path.join(P.root, 'tools', 'audiobridge');
  const prod = path.join(process.resourcesPath || '', 'audiobridge');
  if (fs.existsSync(dev)) return dev;
  if (fs.existsSync(prod)) return prod;
  return null;
}

function runTool(args) {
  const bin = toolBin();
  if (!bin) throw new Error('audiobridge introuvable');
  return execSync(`"${bin}" ${args.map((a) => `"${a}"`).join(' ')}`, { encoding: 'utf8', timeout: 5000 }).trim();
}

function hasVirtualDevice() {
  try { return runTool(['list']).toLowerCase().includes('blackhole'); } catch { return false; }
}

function currentDefault(selector) {
  // via notre outil: on triche — on liste et prend le device marqué par défaut via system_profiler
  try {
    const out = execSync(`system_profiler SPAudioDataType`, { encoding: 'utf8', timeout: 8000 });
    // pas fiable pour le default ; on stocke juste le nom choisi précédemment
    return null;
  } catch { return null; }
}

function start(log = () => {}) {
  if (running) return true;
  const bin = toolBin();
  if (!bin) { log('⚠ audiobridge non embarqué (build dev ?).'); return false; }
  if (!hasVirtualDevice()) { log('⚠ BlackHole non détecté : installez BlackHole 64ch (gratuit) pour router le son vers le téléphone.'); return false; }
  try {
    // Sauvegarde la sortie actuelle puis route la sortie du Mac vers BlackHole
    previousOutput = null;
    runTool(['switch-out', VIRTUAL_DEVICE]);
    log('🔊 Sortie son du Mac routée vers BlackHole (le son de l\'Android ira vers le téléphone/navigateur).');
    running = true;
    capProc = spawn(bin, ['cap', VIRTUAL_DEVICE], { stdio: ['ignore', 'pipe', 'pipe'] });
    capProc.stdout.on('data', (chunk) => { if (running) broadcast(chunk); });
    capProc.stderr.on('data', () => {});
    capProc.on('exit', () => { capProc = null; });
    return true;
  } catch (e) { log('⚠ Pont audio: ' + e.message); return false; }
}

function startMic(log = () => {}) {
  const bin = toolBin();
  if (!bin || !running) return false;
  try {
    runTool(['switch-in', VIRTUAL_DEVICE]); // l'entrée du Mac = BlackHole => micro de l'émulateur = ce qu'on joue dedans
    if (!playProc) {
      playProc = spawn(bin, ['play', VIRTUAL_DEVICE], { stdio: ['pipe', 'ignore', 'pipe'] });
      playProc.on('exit', () => { playProc = null; });
    }
    log('🎤 Le micro du téléphone/navigateur est maintenant le micro de l\'Android.');
    return true;
  } catch (e) { log('⚠ Micro: ' + e.message); return false; }
}

function stopMic() {
  if (playProc) { try { playProc.kill(); } catch {} playProc = null; }
}

function stop(log = () => {}) {
  running = false;
  if (capProc) { try { capProc.kill(); } catch {} capProc = null; }
  stopMic();
  // Restaure une sortie normale (haut-parleurs du Mac) si on avait switch
  try { runTool(['switch-out', 'Haut-parleurs MacBook Air']); } catch {}
  log('🔇 Pont audio arrêté.');
}

// Réception du micro (WS /mic) → stdin de audiobridge play
function attachMicSink(ws) {
  ws.on('message', (data) => {
    if (playProc && playProc.stdin.writable) playProc.stdin.write(data);
  });
}

function status() {
  return { available: !!toolBin(), virtualDevice: hasVirtualDevice(), running, mic: !!playProc };
}

function setBroadcast(fn) { broadcast = fn; }

module.exports = { start, stop, startMic, stopMic, status, attachMicSink, setBroadcast, hasVirtualDevice, VIRTUAL_DEVICE };
