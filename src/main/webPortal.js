'use strict';
// Portail web DroidWeb (v2) : servi par l'app sur 0.0.0.0:8001.
// - liste des Android actifs avec deep-links ws-scrcpy complets (player + ws + qualité)
// - panneau réglages qualité/latence (presets + manuel), mémorisé en localStorage côté client
// - reprise de la dernière session (dernier appareil utilisé)
// - téléchargement de l'app DroidWeb Client (APK)
const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const QRCode = require('qrcode');
const { WebSocketServer, WebSocket } = require('ws');
const { P, loadState, pairToken, certFingerprint, pairedDevices, issueDevice, verifyDeviceAuth, forgetDevice } = require('./paths');
const emu = require('./emulatorControl');
const audioBridge = require('./audioBridge');
const { isPrivateIP, allowPairInfo } = require('./networkPolicy');
const APP_VERSION = require('../../package.json').version;

function ensureCerts() {
  // Certificat auto-signé embarqué (assets/certs) copié dans ~/DroidWeb/certs
  fs.mkdirSync(P.certs, { recursive: true });
  const srcDir = path.join(__dirname, '..', '..', 'assets', 'certs');
  for (const f of ['cert.pem', 'key.pem']) {
    const dst = path.join(P.certs, f);
    if (!fs.existsSync(dst)) {
      const src = path.join(srcDir, f);
      if (fs.existsSync(src)) fs.copyFileSync(src, dst);
    }
  }
  return fs.existsSync(path.join(P.certs, 'cert.pem')) && fs.existsSync(path.join(P.certs, 'key.pem'));
}

function checkToken(req, url) {
  const required = pairToken();
  if (!required) return true;
  let t = url.searchParams.get('token') || req.headers['x-droidweb-token'];
  // Les sous-ressources d'une page (js/css/favicon) n'ont pas ?token= dans l'URL :
  // on récupère le token depuis le Referer de la page (qui, elle, l'a).
  if (!t) {
    const m = String(req.headers['referer'] || '').match(/[?&]token=([^&]+)/);
    if (m) t = decodeURIComponent(m[1]);
  }
  if (t === required) return true;
  // Appareil appairé (clé persistante) : auth par HMAC, la clé ne transite jamais.
  // Headers : x-droidweb-device, x-droidweb-ts, x-droidweb-auth (HMAC-SHA256 base64url)
  const dev = req.headers['x-droidweb-device'];
  const ts = req.headers['x-droidweb-ts'];
  const hmac = req.headers['x-droidweb-auth'];
  if (dev && ts && hmac) {
    const d = verifyDeviceAuth(String(dev), String(ts), String(hmac));
    if (d) { req.pairedDevice = d; return true; }
  }
  return false;
}

let server = null;
let loopbackServer = null;

// ---------- Journal des connexions (affiché dans la console PC) ----------
const connLog = []; // {t, event, ip, detail}
const activeStreams = new Map(); // ws -> {ip, since, via}
function clientIP(req) {
  return (req.headers['cf-connecting-ip'] || req.headers['x-forwarded-for'] || req.socket.remoteAddress || '?')
    .toString().replace('::ffff:', '').split(',')[0].trim();
}
function logConn(event, req, detail = '', status = 'info', reason = '') {
  const ip = clientIP(req);
  connLog.push({ t: new Date().toISOString(), event, ip, detail, status, reason });
  if (connLog.length > 200) connLog.shift();
  console.log(`[conn] [${status}] ${event} depuis ${ip} ${detail}${reason ? ' — ' + reason : ''}`);
}
function logRaw(event, remoteAddr, detail = '', status = 'info', reason = '') {
  connLog.push({ t: new Date().toISOString(), event, ip: remoteAddr || '?', detail, status, reason });
  if (connLog.length > 200) connLog.shift();
  console.log(`[conn] [${status}] ${event} depuis ${remoteAddr} ${detail}${reason ? ' — ' + reason : ''}`);
}
function clientsStatus() {
  return { active: [...activeStreams.values()], log: connLog.slice(-120) };
}
let clientApkPath = null;
let wssAudio = null;
let wssMic = null;
let wssStream = null;

function setClientApkPath(p) { clientApkPath = p; }

// Presets qualité vidéo → query params ws-scrcpy (patch DroidWeb dans le client)
const PRESETS = {
  auto:    { label: 'Automatique (défaut)', params: {} },
  haute:   { label: 'Haute qualité (latence un peu plus haute)', params: { vBitrate: 16000, vMaxFps: 60, vIFrame: 5 } },
  latence: { label: 'Faible latence (qualité réduite)', params: { vBitrate: 6000, vMaxFps: 60, vMaxSize: 1280, vIFrame: 2, vCodec: 'tune=zerolatency' } },
};

function qualityQuery(q) {
  // q = {preset:'auto'|'haute'|'latence', vBitrate?, vMaxFps?, vMaxSize?, vIFrame?, vCodec?}
  let p = {};
  if (q && q.preset && PRESETS[q.preset]) p = { ...PRESETS[q.preset].params };
  if (q && q.manuel) {
    if (q.vBitrate) p.vBitrate = q.vBitrate;
    if (q.vMaxFps) p.vMaxFps = q.vMaxFps;
    if (q.vMaxSize) p.vMaxSize = q.vMaxSize;
    if (q.vIFrame) p.vIFrame = q.vIFrame;
    if (q.vCodec) p.vCodec = q.vCodec; else if (q.preset === 'latence') p.vCodec = 'tune=zerolatency';
  }
  return new URLSearchParams(p).toString();
}

function defaultQuality() {
  const st = loadState();
  return (st.settings && st.settings.quality) || { preset: 'auto' };
}

function streamUrl(host, serial, q) {
  const qs = qualityQuery(q);
  const params = new URLSearchParams({
    action: 'stream',
    udid: serial,
    player: '__PLAYER__', // remplacé côté client (détection navigateur)
    ws: `ws://${host.split(':')[0]}:${P.port}/?action=goog-device-list`,
    fitToScreen: '1',
  });
  if (qs) params.__qs = qs; // séparé pour pas casser URLSearchParams interne
  return params;
}

async function listDevices() {
  let out = '';
  try { out = await emu.adb(['devices']); } catch { return []; }
  const serials = out.split('\n').slice(1)
    .map((l) => l.trim()).filter(Boolean)
    .map((l) => l.split(/\s+/))
    .filter((p) => p[1] === 'device')
    .map((p) => p[0]);
  return Promise.all(serials.map(async (serial) => {
    const prop = async (name) => {
      try { return (await emu.adb(['-s', serial, 'shell', 'getprop', name])).trim(); } catch { return ''; }
    };
    let battery = '';
    try {
      const d = await emu.adb(['-s', serial, 'shell', 'dumpsys', 'battery']);
      const m = d.match(/level:\s*(\d+)/);
      if (m) battery = m[1] + ' %';
    } catch {}
    const [model, release, sdk, name] = await Promise.all([
      prop('ro.product.model'), prop('ro.build.version.release'), prop('ro.build.version.SDK'), prop('ro.product.device'),
    ]);
    return {
      serial,
      model: model || name || serial,
      android: release ? `Android ${release} (API ${sdk || '?'})` : 'Android (version inconnue)',
      battery,
    };
  }));
}

function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function portalPage(host, devices, qrDataUrl, apkAvailable, defQuality, qParam, token) {
  // Nouvelle stratégie : le client ne touche PLUS le port 8000. Tout passe par le portail :
  // - page player ws-scrcpy servie via /ws-scrcpy (proxy interne vers 8000)
  // - flux vidéo via /stream (proxy WS interne vers 8000)
  // En LAN : host = IP locale -> on ajoute :8001. Via relais Internet : host = domaine public -> rien.
  const hostPart = host.split(':')[0];
  const viaRelay = !isPrivateIP(hostPart);
  const portPart = viaRelay ? '' : `:${P.portalPort}`;
  const wsBase = `https://${hostPart}${portPart}/ws-scrcpy`;          // page player (proxy)
  const streamWsBase = `wss://${hostPart}${portPart}/stream`;          // flux vidéo (proxy WS)
  const selfUrl = `https://${host}/?token=${token}`;
  const defQs = qualityQuery(defQuality);
  const defPreset = ['auto', 'haute', 'latence', 'manuel'].includes(qParam || '') ? qParam : '';
  const cards = devices.length
    ? devices.map((d) => `
      <div class="dev" data-serial="${esc(d.serial)}">
        <div class="dev-info">
          <div class="dev-name">🤖 ${esc(d.model)}</div>
          <div class="dev-sub">${esc(d.android)}${d.battery ? ' · 🔋 ' + esc(d.battery) : ''} · <span class="mono">${esc(d.serial)}</span></div>
        </div>
        <a class="btn-open stream-link" data-serial="${esc(d.serial)}" href="#" target="_blank" rel="noopener">▶ Ouvrir Android</a>
      </div>`).join('')
    : `<div class="empty">😴 Aucun Android actif pour le moment.<br>Démarrez l'émulateur depuis l'application <b>DroidWeb</b> sur cet ordinateur, puis revenez ici.<br><button class="btn-open" id="btn-refresh">🔁 Rafraîchir</button></div>`;

  return `<!DOCTYPE html>
<html lang="fr"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>DroidWeb — Portail</title>
<style>
:root{--bg:#0a0e1a;--card:rgba(255,255,255,.07);--line:rgba(255,255,255,.14);--txt:#fff;--dim:#ffffff88;--acc:#00897b;--acc2:#3d5afe;font-size:100%}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;font-family:-apple-system,system-ui,'Segoe UI',Roboto,sans-serif;color:var(--txt);font-size:1rem;line-height:1.5;
background:radial-gradient(120% 100% at 15% 10%,#1a237e 0%,transparent 55%),radial-gradient(120% 120% at 90% 100%,#311b92 0%,transparent 60%),var(--bg);
min-height:100vh;padding:1.5rem;overflow-wrap:break-word}
.wrap{max-width:42rem;margin:0 auto;width:100%}
header{display:flex;align-items:center;gap:.75rem;margin-bottom:.4rem;flex-wrap:wrap}
.logo{font-size:2.4rem}
h1{margin:0;font-size:1.65rem}
.tag{color:var(--dim);font-size:.85rem;margin-bottom:1.4rem}
.card{background:var(--card);border:1px solid var(--line);border-radius:1.4rem;padding:1.4rem;margin-bottom:1.1rem;backdrop-filter:blur(8px)}
h2{margin:0 0 .75rem;font-size:1.05rem}
.hint{color:var(--dim);font-size:.8rem;line-height:1.6}
.mono{font-family:ui-monospace,monospace;font-size:.75rem}
.grid{display:grid;grid-template-columns:auto 1fr;gap:1.1rem;align-items:center}
@media(max-width:35rem){.grid{grid-template-columns:1fr;justify-items:center}}
.qr{background:#fff;border-radius:1rem;padding:.6rem;width:fit-content;max-width:100%}
.qr img{display:block;width:min(11.25rem,45vw);height:auto}
.url{font-family:ui-monospace,monospace;background:#0009;border-radius:.6rem;padding:.6rem .75rem;overflow-wrap:anywhere;font-size:.95rem;cursor:pointer;margin:.5rem 0}
a.btn{display:inline-block;margin:.4rem .5rem 0 0;padding:.7rem 1.25rem;border-radius:999px;background:var(--acc);color:#fff;text-decoration:none;font-weight:600}
a.btn.alt{background:var(--acc2)}
.dev{display:flex;align-items:center;justify-content:space-between;gap:.9rem;flex-wrap:wrap;background:rgba(255,255,255,.06);border:1px solid var(--line);border-radius:1rem;padding:.9rem 1rem;margin-bottom:.6rem}
.dev-name{font-weight:700;font-size:1rem}
.dev-sub{color:var(--dim);font-size:.82rem;margin-top:.2rem;overflow-wrap:anywhere}
.btn-open{display:inline-block;padding:.7rem 1.25rem;border-radius:999px;background:var(--acc);color:#fff;text-decoration:none;font-weight:700;white-space:normal;text-align:center;border:0;font-size:.95rem;cursor:pointer}
.btn-open.alt{background:var(--acc2)}
.empty{text-align:center;color:var(--dim);padding:1.1rem .4rem;line-height:1.8}
.foot{color:#ffffff55;font-size:.7rem;text-align:center;margin-top:.5rem;line-height:1.7}
.presets{display:flex;gap:.5rem;flex-wrap:wrap;margin-bottom:.75rem}
.preset{padding:.55rem 1rem;border-radius:999px;border:1px solid var(--line);background:rgba(255,255,255,.06);color:var(--txt);cursor:pointer;font-size:.85rem}
.preset.on{background:var(--acc);border-color:var(--acc);font-weight:700}
.sliders{display:grid;grid-template-columns:1fr 1fr;gap:.6rem 1.1rem}
@media(max-width:35rem){.sliders{grid-template-columns:1fr}}
.sliders label{font-size:.78rem;color:var(--dim);display:block;margin-bottom:.2rem}
.sliders input{width:100%}
.sliders .val{color:#fff;font-weight:600}
.note-audio{margin-top:.75rem;padding:.6rem .75rem;border-radius:.75rem;background:rgba(255,193,7,.12);border:1px solid rgba(255,193,7,.35);font-size:.78rem;color:#ffe082;line-height:1.6}
</style></head>
<body><div class="wrap">
<header><div class="logo">🤖</div><div><h1>DroidWeb</h1><div class="tag">Le vrai Android de cet ordinateur, dans votre navigateur</div></div></header>

<div class="card">
  <h2>📱 Depuis ce téléphone / tablette</h2>
  <div class="grid">
    <div class="qr">${qrDataUrl ? `<img src="${qrDataUrl}" alt="QR code">` : ''}</div>
    <div>
      <div class="hint">Scannez ce QR code avec un autre appareil (même Wi-Fi), ou copiez l'adresse :</div>
      <div class="url" id="u">${esc(selfUrl)}</div>
      <a class="btn" href="${wsBase}/?token=${token}" target="_blank" rel="noopener">🖥 Liste ws-scrcpy</a>
      ${apkAvailable ? '<a class="btn alt" href="/DroidWeb-Client.apk" download>⬇ App DroidWeb Client (APK)</a>' : ''}
    </div>
  </div>
</div>

<div class="card">
  <h2>⚙️ Qualité vidéo & latence <span class="hint">(mémorisée sur cet appareil)</span></h2>
  <div class="presets" id="presets">
    <button class="preset" data-preset="auto">🤖 Automatique</button>
    <button class="preset" data-preset="haute">✨ Haute qualité</button>
    <button class="preset" data-preset="latence">⚡ Faible latence</button>
    <button class="preset" data-preset="manuel">🛠 Manuel</button>
  </div>
  <div class="sliders hidden" id="sliders">
    <div><label>Débit vidéo : <span class="val" id="v-vBitrate">8</span> Mbit/s</label><input type="range" id="vBitrate" min="1" max="32" value="8"></div>
    <div><label>Images/s max : <span class="val" id="v-vMaxFps">60</span></label><input type="range" id="vMaxFps" min="15" max="120" step="5" value="60"></div>
    <div><label>Résolution max : <span class="val" id="v-vMaxSize">1920</span> px</label><input type="range" id="vMaxSize" min="480" max="2160" step="80" value="1920"></div>
    <div><label>Image clé toutes les : <span class="val" id="v-vIFrame">5</span> s</label><input type="range" id="vIFrame" min="1" max="10" value="5"></div>
  </div>
  <p class="hint" style="margin-top:10px">💡 « Haute qualité » = plus de détails, latence légèrement plus haute. « Faible latence » = image plus petite et réactive, idéale pour jouer. Le réglage s'applique au prochain « ▶ Ouvrir Android ».</p>
</div>

<div class="card">
  <h2>▶ Android actifs sur cet ordinateur <span class="hint">(rafraîchi toutes les 4 s)</span></h2>
  <div id="last-session"></div>
  <div id="devs">${cards}</div>
</div>

<div class="card">
  <h2>🔊 Audio</h2>
  <div class="note-audio">Le moteur d'affichage actuel (ws-scrcpy) transporte la <b>vidéo</b> vers ce navigateur ; le <b>son de l'Android sort sur l'ordinateur</b> (haut-parleurs du Mac/PC — réglable dans l'app DroidWeb, onglet « ⚙️ Réglages »). Le micro utilisé dans l'Android est celui de l'ordinateur. La sélection du casque/écouteurs Bluetooth de ce téléphone se fait automatiquement par le système lorsque le son arrivera.</div>
</div>

<div class="foot">L'APK DroidWeb Client offre en plus la connexion mémorisée, le scan réseau et les tests de puissance.<br>
Si cette page est inaccessible depuis un autre appareil : même Wi-Fi requis, et autorisez « DroidWeb » dans le pare-feu de l'ordinateur.<br>Android est une marque de Google LLC.</div>
</div>
<script>
var WS_BASE = ${JSON.stringify(wsBase)};
var STREAM_WS = ${JSON.stringify(streamWsBase)};
var DEF_QS = ${JSON.stringify(defQs)};
var DEF_PRESET = ${JSON.stringify(defPreset)};
var TOKEN = ${JSON.stringify(token)};
var u = document.getElementById('u');
u.onclick = function(){ navigator.clipboard && navigator.clipboard.writeText(this.textContent); };

function pickPlayer(){
  try { if (window.VideoDecoder) return 'webcodecs'; } catch(e){}
  try { if (window.MediaSource && MediaSource.isTypeSupported('video/mp4; codecs="avc1.42E01E"')) return 'mse'; } catch(e){}
  return 'broadway';
}
function savedQ(){
  try {
    var s = localStorage.getItem('droidweb-q');
    if (s) return JSON.parse(s);
    if (DEF_PRESET) return {preset: DEF_PRESET};
  } catch(e){}
  return {preset:'auto'};
}
function saveQ(q){ try { localStorage.setItem('droidweb-q', JSON.stringify(q)); } catch(e){} }
function qsFromQ(q){
  var p = new URLSearchParams();
  var preset = {auto:{}, haute:{vBitrate:16000,vMaxFps:60,vIFrame:5}, latence:{vBitrate:6000,vMaxFps:60,vMaxSize:1280,vIFrame:2,vCodec:'tune=zerolatency'}}[q.preset] || {};
  var src = (q.preset==='manuel') ? q : preset;
  for (var k in src){ if(k==='preset'||k==='manuel') continue; if(src[k]) p.set(k, src[k]); }
  return p.toString();
}
function streamHref(serial){
  var q = savedQ();
  var p = new URLSearchParams({action:'stream', udid:serial, player:pickPlayer(), ws:STREAM_WS+'?action=goog-device-list&token='+encodeURIComponent(TOKEN), fitToScreen:'1'});
  var qs = qsFromQ(q); if (qs) p.set('__dummy',''); // placeholder
  var extra = qs ? '&'+qs : '';
  // ⚠ pas de "/" entre le token et "#!" : sinon le token est lu "TOKEN/" → 403 côté ws-scrcpy
  var href = WS_BASE + '/?token=' + encodeURIComponent(TOKEN) + '#!' + p.toString().replace('__dummy=&','') + extra;
  try { localStorage.setItem('droidweb-last-udid', serial); } catch(e){}
  return href;
}
function refreshLinks(){
  document.querySelectorAll('.stream-link').forEach(function(a){
    a.setAttribute('href', streamHref(a.getAttribute('data-serial')));
  });
  var last = null; try { last = localStorage.getItem('droidweb-last-udid'); } catch(e){}
  var el = document.getElementById('last-session');
  var exists = last && Array.from(document.querySelectorAll('.stream-link')).some(function(a){
    return a.getAttribute('data-serial') === last;
  });
  el.replaceChildren();
  if (exists) {
    var link = document.createElement('a');
    link.className = 'btn-open alt';
    link.style.display = 'inline-block';
    link.style.marginBottom = '10px';
    link.href = streamHref(last);
    link.target = '_blank';
    link.rel = 'noopener';
    link.textContent = '🔁 Reprendre la dernière session (' + last + ')';
    el.appendChild(link);
  }
}

function esc(s){
  return String(s).replace(/[&<>"']/g, function(c){ return ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]); });
}

// UI presets
var q = savedQ();
function setPresetUI(){
  document.querySelectorAll('.preset').forEach(function(b){
    b.classList.toggle('on', b.getAttribute('data-preset') === q.preset);
  });
  document.getElementById('sliders').classList.toggle('hidden', q.preset !== 'manuel');
}
document.querySelectorAll('.preset').forEach(function(b){
  b.onclick = function(){ q = {preset: b.getAttribute('data-preset')}; saveQ(q); setPresetUI(); refreshLinks(); };
});
['vBitrate','vMaxFps','vMaxSize','vIFrame'].forEach(function(id){
  var el = document.getElementById(id);
  el.value = q[id] || el.value;
  document.getElementById('v-'+id).textContent = el.value;
  el.oninput = function(){
    document.getElementById('v-'+id).textContent = el.value;
    q.preset = 'manuel'; q[id] = parseInt(el.value,10); saveQ(q); setPresetUI(); refreshLinks();
  };
});
setPresetUI(); refreshLinks();
setInterval(refreshLinks, 4000);

// ---------- Lecteur audio (WebSocket /audio → WebAudio) ----------
var actx = null, gainNode = null, nextTime = 0, audioMuted = false, audioStarted = false;
var aVol = 100, aDelay = 250;
try { var sa = JSON.parse(localStorage.getItem('droidweb-audio')||'{}'); aVol = sa.vol ?? 100; aDelay = sa.delay ?? 250; audioMuted = !!sa.muted; } catch(e){}
function saveAudioCfg(){ try { localStorage.setItem('droidweb-audio', JSON.stringify({vol:aVol, delay:aDelay, muted:audioMuted})); } catch(e){} }
function audioStart(){
  if (audioStarted) return; audioStarted = true;
  actx = new (window.AudioContext||window.webkitAudioContext)({sampleRate:48000});
  gainNode = actx.createGain(); gainNode.gain.value = (audioMuted?0:aVol/100); gainNode.connect(actx.destination);
  var ws = new WebSocket((location.protocol==='https:'?'wss://':'ws://')+location.host+'/audio');
  ws.binaryType = 'arraybuffer';
  nextTime = actx.currentTime + aDelay/1000 + 0.12;
  ws.onmessage = function(ev){
    if (!actx) return;
    var int16 = new Int16Array(ev.data);
    var ab = actx.createBuffer(1, int16.length, 48000);
    var ch = ab.getChannelData(0);
    for (var i=0;i<int16.length;i++) ch[i] = int16[i]/32768;
    var src = actx.createBufferSource(); src.buffer = ab; src.connect(gainNode);
    var t = Math.max(nextTime, actx.currentTime + 0.03);
    src.start(t); nextTime = t + int16.length/48000;
    if (nextTime < actx.currentTime - 1) nextTime = actx.currentTime + 0.05; // resynchro si retard
  };
  ws.onclose = function(){ audioStarted = false; setTimeout(audioStart, 1500); };
}
document.getElementById('aVol').value = aVol; document.getElementById('a-vol').textContent = aVol;
document.getElementById('aDelay').value = aDelay; document.getElementById('a-delay').textContent = aDelay;
document.getElementById('aVol').oninput = function(){ aVol=+this.value; document.getElementById('a-vol').textContent=aVol; if(gainNode) gainNode.gain.value = audioMuted?0:aVol/100; saveAudioCfg(); };
document.getElementById('aDelay').oninput = function(){ aDelay=+this.value; document.getElementById('a-delay').textContent=aDelay; nextTime = 0; saveAudioCfg(); };
document.getElementById('btn-audio-toggle').onclick = function(){
  audioMuted = !audioMuted; if(gainNode) gainNode.gain.value = audioMuted?0:aVol/100;
  this.textContent = audioMuted ? '🔊 Remettre le son' : '🔇 Couper le son'; saveAudioCfg();
};
// ---------- Micro du navigateur/téléphone → Android (WS /mic) ----------
var micWs = null, micStream = null, micProc = null;
document.getElementById('btn-mic').onclick = async function(){
  var btn = this;
  if (micWs) { // stop
    try { micProc && micProc.disconnect(); micStream && micStream.getTracks().forEach(t=>t.stop()); micWs.close(); } catch(e){}
    micWs = null; btn.textContent = '🎤 Utiliser mon micro dans l\'Android'; document.getElementById('mic-state').textContent = '';
    return;
  }
  try {
    micStream = await navigator.mediaDevices.getUserMedia({audio:{echoCancellation:true, noiseSuppression:true}});
    var mctx = new (window.AudioContext||window.webkitAudioContext)({sampleRate:48000});
    var src = mctx.createMediaStreamSource(micStream);
    micProc = mctx.createScriptProcessor(2048, 1, 1);
    micWs = new WebSocket((location.protocol==='https:'?'wss://':'ws://')+location.host+'/mic');
    micWs.binaryType = 'arraybuffer';
    micProc.onaudioprocess = function(e){
      if (!micWs || micWs.readyState !== 1) return;
      var inp = e.inputBuffer.getChannelData(0);
      var out = new Int16Array(inp.length);
      for (var i=0;i<inp.length;i++){ var v=Math.max(-1,Math.min(1,inp[i])); out[i]= v<0 ? v*32768 : v*32767; }
      micWs.send(out.buffer);
    };
    src.connect(micProc); micProc.connect(mctx.destination);
    btn.textContent = '🎤 Micro actif ✔ (arrêter)';
    document.getElementById('mic-state').textContent = 'Parlez : votre micro est celui de l\'Android.';
  } catch(e) { document.getElementById('mic-state').textContent = '⚠ Micro refusé : ' + e.message; }
};
// ---------- statut audio ----------
fetch('/api/audio').then(r=>r.json()).then(function(a){
  var el = document.getElementById('audio-state');
  if (a.running) { el.textContent = '🟢 pont audio actif'; document.getElementById('audio-off').classList.add('hidden'); document.getElementById('audio-on').classList.remove('hidden'); audioStart(); }
  else if (!a.available) el.textContent = '🟡 outil audio absent (build dev)';
  else if (!a.virtualDevice) el.textContent = '🟡 BlackHole non détecté sur l\'ordinateur';
  else el.textContent = '⚪ inactif (activez dans l\'app DroidWeb)';
}).catch(function(){});

async function refresh(){
  try{
    var r = await fetch('/api/devices'); var d = await r.json();
    var el = document.getElementById('devs');
    if(!d.devices.length){
      el.innerHTML = '<div class="empty">😴 Aucun Android actif pour le moment.<br>Démarrez l\'émulateur depuis l\'application <b>DroidWeb</b> sur cet ordinateur.<br><button class="btn-open" onclick="location.reload()">🔁 Rafraîchir</button></div>';
      return;
    }
    el.innerHTML = d.devices.map(function(x){
      return '<div class="dev"><div class="dev-info"><div class="dev-name">🤖 '+esc(x.model)+'</div><div class="dev-sub">'+esc(x.android)+(x.battery?' · 🔋 '+esc(x.battery):'')+' · <span class="mono">'+esc(x.serial)+'</span></div></div>'+
      '<a class="btn-open stream-link" data-serial="'+esc(x.serial)+'" href="#" target="_blank" rel="noopener">▶ Ouvrir Android</a></div>';
    }).join('');
    refreshLinks();
  }catch(e){}
}
setInterval(refresh, 4000);
</script></body></html>`;
}

async function handle(req, res) {
  const host = req.headers.host || `localhost:${P.portalPort}`;
  const url = new URL(req.url, `https://${host}`);

  if (url.pathname === '/healthz') {
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('ok');
    return;
  }

  // Découverte LAN (bouton « Scanner mon réseau » de l'app mobile) : infos PUBLIQUES, sans token.
  // Sert uniquement à identifier un ordinateur DroidWeb sur le même Wi-Fi.
  if (url.pathname === '/api/discover') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({ app: 'DroidWeb', version: APP_VERSION, portalPort: P.portalPort, streamPort: P.port }));
    return;
  }

  // Appairage : même contenu que le QR code affiché sur l'ordinateur (token + empreinte du certificat).
  // Public sur le LAN uniquement (scan réseau = même Wi-Fi). Via Internet (tunnel Cloudflare),
  // le token ne se récupère PAS ici : il est transmis uniquement via le QR « Accès Internet ».
  if (url.pathname === '/api/pairinfo') {
    const socketIP = req.socket.remoteAddress || '';
    const ip = socketIP.replace('::ffff:', '');
    if (!allowPairInfo(socketIP, req.headers['cf-connecting-ip'])) {
      res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: 'pairinfo réservé au réseau local — via Internet, scannez le QR « Accès Internet » affiché sur l\'ordinateur.' }));
      return;
    }
    console.log(`[pairinfo] appairage demandé depuis ${ip}`);
    const issued = issueDevice('Appareil ' + clientIP(req));
    logConn('🔑 appairage RÉUSSI — clé persistante délivrée pour ' + issued.deviceId, req, '', 'ok');
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({ app: 'DroidWeb', version: APP_VERSION, token: pairToken(), fp: certFingerprint(), port: P.portalPort, streamPort: P.port, v: 2, deviceId: issued.deviceId, deviceKey: issued.key, deviceName: issued.name }));
    return;
  }

  // Sécurité : token d'appairage requis (affiché en QR dans l'app PC)
  if (!checkToken(req, url)) {
    logConn('❌ tentative ÉCHOUÉE', req, url.pathname, 'err', 'token invalide');
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('🔒 Token DroidWeb invalide. Scannez le QR code affiché dans l\'application DroidWeb sur l\'ordinateur.');
    return;
  }

  // Gestion des appareils appairés (clés persistantes) — token global requis
  if (url.pathname === '/api/paired') {
    if (url.searchParams.get('forget')) { forgetDevice(url.searchParams.get('forget')); }
    const list = Object.entries(pairedDevices()).map(([id, d]) => ({ deviceId: id, name: d.name, since: d.since, lastSeen: d.lastSeen }));
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({ devices: list }));
    return;
  }

  // Journal des connexions pour la console PC (token requis)
  if (url.pathname === '/api/clients') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(clientsStatus()));
    return;
  }

  // URL publique du tunnel Internet (Cloudflare), si actif — token requis
  if (url.pathname === '/api/tunnel') {
    const st = loadState();
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({ url: st.tunnelUrl || null, since: st.tunnelSince || null }));
    return;
  }

  if (url.pathname === '/api/devices') {
    logConn('🔍 consultation des appareils EN COURS' + (req.pairedDevice ? ' — appareil reconnu: ' + req.pairedDevice.name : ''), req, '', 'en-cours');
    try {
      const devices = await listDevices();
      logConn('🔍 consultation des appareils RÉUSSIE', req, devices.length + ' appareil(s)', 'ok');
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ devices, port: P.port, quality: defaultQuality() }));
    } catch (e) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: e.message, devices: [] }));
    }
    return;
  }

  if (url.pathname === '/api/audio') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ...audioBridge.status(), portalPort: P.portalPort }));
    return;
  }

  // Proxy des assets du player ws-scrcpy (port 8000, interne) servis via le portail :
  // /ws-scrcpy/... -> https://127.0.0.1:8000/... (query conservée, donc le token passe)
  if (url.pathname.startsWith('/ws-scrcpy/')) {
    const target = '/' + url.pathname.slice('/ws-scrcpy/'.length) + (url.search || '');
    try {
      const upReq = https.request({
        host: '127.0.0.1', port: P.port, path: target, method: req.method,
        headers: { ...req.headers, host: `127.0.0.1:${P.port}` },
        agent: new https.Agent({ rejectUnauthorized: false }),
      }, (upRes) => {
        res.writeHead(upRes.statusCode || 502, upRes.headers);
        upRes.pipe(res);
      });
      upReq.on('error', (e) => { try { res.writeHead(502); res.end(String(e)); } catch {} });
      req.pipe(upReq);
    } catch (e) { try { res.writeHead(502); res.end(String(e)); } catch {} }
    return;
  }

  if (url.pathname === '/DroidWeb-Client.apk') {
    if (clientApkPath && fs.existsSync(clientApkPath)) {
      res.writeHead(200, {
        'Content-Type': 'application/vnd.android.package-archive',
        'Content-Disposition': 'attachment; filename="DroidWeb-Client.apk"',
        'Content-Length': fs.statSync(clientApkPath).size,
      });
      fs.createReadStream(clientApkPath).pipe(res);
    } else {
      res.writeHead(404); res.end('APK client non embarqué dans cette build.');
    }
    return;
  }

  try {
    const devices = await listDevices();
    const token = pairToken();
    const selfUrl = `https://${host}/?token=${token}`;
    const qrDataUrl = await QRCode.toDataURL(selfUrl, { margin: 1, width: 360 }).catch(() => '');
    const html = portalPage(host, devices, qrDataUrl, !!(clientApkPath && fs.existsSync(clientApkPath)), defaultQuality(), url.searchParams.get('q'), token);
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(html);
  } catch (e) {
    res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Erreur portail: ' + e.message);
  }
}

function start() {
  return new Promise((resolve, reject) => {
    if (server) return resolve(server.address());
    ensureCerts();
    const useTls = fs.existsSync(path.join(P.certs, 'cert.pem')) && fs.existsSync(path.join(P.certs, 'key.pem'));
    if (!useTls) return reject(new Error('Certificats TLS absents : démarrage HTTP du portail refusé. Réinstallez les certificats DroidWeb.'));
    const onReq = (req, res) => { handle(req, res).catch((e) => { try { res.writeHead(500); res.end(String(e)); } catch {} }); };
    server = https.createServer({ cert: fs.readFileSync(path.join(P.certs, 'cert.pem')), key: fs.readFileSync(path.join(P.certs, 'key.pem')) }, onReq);
    wssAudio = new WebSocketServer({ noServer: true });
    wssMic = new WebSocketServer({ noServer: true });
    wssStream = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 * 1024 });
    server.on('upgrade', (req, socket, head) => {
      const u = new URL(req.url, 'https://x');
      if (!checkToken(req, u)) { socket.write('HTTP/1.1 403 Forbidden\r\n\r\n'); socket.destroy(); return; }
      const p = u.pathname;
      if (p === '/audio') wssAudio.handleUpgrade(req, socket, head, (ws) => wssAudio.emit('connection', ws, req));
      else if (p === '/mic') wssMic.handleUpgrade(req, socket, head, (ws) => { audioBridge.attachMicSink(ws); wssMic.emit('connection', ws, req); });
      else if (p === '/stream') {
        // Proxy du flux ws-scrcpy (port 8000) via le portail : indispensable pour le tunnel Internet
        // (un tunnel Cloudflare = une seule origine). Query string conservée (action, udid, token...).
        // ws-scrcpy écoute en WSS (cert auto-signé local) quand les certs existent → on se connecte
        // en wss avec rejectUnauthorized:false (loopback, cert connu), sinon en ws.
        wssStream.handleUpgrade(req, socket, head, (clientWs) => {
          const via = isPrivateIP(clientIP(req)) ? 'LAN/Wi-Fi' : 'Internet (tunnel)';
          activeStreams.set(clientWs, { ip: clientIP(req), since: new Date().toISOString(), via });
          logConn('🟡 connexion flux vidéo EN COURS', req, `via ${via}`, 'en-cours');
          clientWs.on('close', () => {
            activeStreams.delete(clientWs);
            logConn('⚫ déconnecté', req, `via ${via}`, 'deco');
          });
          const useTls = fs.existsSync(path.join(P.certs, 'cert.pem'));
          const proto = useTls ? 'wss' : 'ws';
          // Le path /stream est propre au proxy : ws-scrcpy n'attend que "/" + la query string
          const qs = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
          let up = null;
          try {
            const opts = {
              headers: { 'x-droidweb-token': u.searchParams.get('token') || req.headers['x-droidweb-token'] || '' },
            };
            if (useTls) opts.agent = new https.Agent({ rejectUnauthorized: false });
            up = new WebSocket(`${proto}://127.0.0.1:${P.port}/${qs}`, opts);
          } catch { try { clientWs.close(); } catch {} return; }
          // débit du flux vidéo (Ko/s) pour diagnostiquer un écran noir
          const stat = { down: 0, up: 0, t: Date.now() };
          const iv = setInterval(() => {
            const dt = (Date.now() - stat.t) / 1000;
            if (dt >= 5) {
              logConn('📊 débit flux vidéo', req, `↓ ${(stat.down / dt / 128).toFixed(0)} Kbit/s (${(stat.down / dt / 1024).toFixed(1)} Ko/s) · ↑ ${(stat.up / dt / 128).toFixed(0)} Kbit/s`, 'info');
              stat.down = 0; stat.up = 0; stat.t = Date.now();
            }
          }, 2000);
          clientWs.on('close', () => clearInterval(iv));
          const pipe = (from, to, add) => {
            from.on('message', (d, isBin) => { try { add(d.length ?? d.byteLength ?? 0); } catch {} try { to.send(d, { binary: isBin }); } catch {} });
            from.on('close', () => { try { to.close(); } catch {} });
            from.on('error', () => { try { to.close(); } catch {} });
          };
          up.on('open', () => {
            logConn('🟢 connexion flux vidéo RÉUSSIE', req, `via ${via}`, 'ok');
            pipe(up, clientWs, (n) => { stat.down += n; });
          });
          pipe(clientWs, up, (n) => { stat.up += n; });
          up.on('unexpected-response', (req2, res) => { logConn('❌ connexion flux ÉCHOUÉE', req, `via ${via}`, 'err', 'ws-scrcpy a répondu HTTP ' + (res && res.statusCode)); try { clientWs.close(); } catch {} });
          up.on('error', (e) => { logConn('❌ connexion flux ÉCHOUÉE', req, `via ${via}`, 'err', String(e.message || e).slice(0, 120)); });
        });
      }
      else socket.destroy();
    });
    audioBridge.setBroadcast((chunk) => {
      for (const c of wssAudio.clients) if (c.readyState === 1) c.send(chunk);
    });
    server.on('error', reject);
    if (useTls) server.on('secureConnection', (ts) => logRaw('🔌 handshake TLS reçu', ts.remoteAddress, '', 'info'));
    server.listen(P.portalPort, '0.0.0.0', () => resolve({ ...server.address(), tls: useTls }));

    // Écoute HTTP loopback (127.0.0.1:8002) réservée au tunnel Internet (cloudflared en origine HTTP) :
    // Cloudflare fait le TLS côté client avec un VRAI certificat → plus de cert auto-signé côté téléphone.
    try {
      loopbackServer = http.createServer(onReq);
      loopbackServer.on('upgrade', (req, socket, head) => server.emit('upgrade', req, socket, head));
      loopbackServer.on('error', () => { try { loopbackServer && loopbackServer.close(); } catch {} loopbackServer = null; });
      loopbackServer.on('connection', (sk) => logRaw('🔌 connexion TCP reçue (loopback/tunnel)', sk.remoteAddress, '', 'info'));
      loopbackServer.listen(8002, '127.0.0.1');
    } catch {}
  });
}

function stop() {
  return new Promise((resolve) => {
    if (!server) return resolve();
    server.close(() => { server = null; resolve(); });
    try { loopbackServer && loopbackServer.close(); loopbackServer = null; } catch {}
    setTimeout(() => { try { server && server.close(); } catch {} server = null; resolve(); }, 1500).unref();
  });
}

module.exports = { start, stop, listDevices, setClientApkPath, qualityQuery, PRESETS, clientsStatus };
