'use strict';
// Portail web DroidWeb : servi par l'app elle-même sur 0.0.0.0:8001.
// Depuis n'importe quel navigateur du même Wi-Fi :
//   http://<IP>:8001  → liste des Android actifs, bouton « Ouvrir » (deep-link ws-scrcpy),
//                      QR code du portail, téléchargement de l'app DroidWeb Client (APK).
const http = require('http');
const fs = require('fs');
const path = require('path');
const QRCode = require('qrcode');
const { P } = require('./paths');
const emu = require('./emulatorControl');

let server = null;
let clientApkPath = null;

function setClientApkPath(p) { clientApkPath = p; }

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

function portalPage(host, devices, qrDataUrl, apkAvailable) {
  const wsBase = `http://${host.replace(/:\d+$/, '')}:${P.port}`;
  const selfUrl = `http://${host}/`;
  const cards = devices.length
    ? devices.map((d) => `
      <div class="dev">
        <div class="dev-info">
          <div class="dev-name">🤖 ${esc(d.model)}</div>
          <div class="dev-sub">${esc(d.android)}${d.battery ? ' · 🔋 ' + esc(d.battery) : ''} · <span class="mono">${esc(d.serial)}</span></div>
        </div>
        <a class="btn-open" href="${wsBase}/#!/action=stream&udid=${encodeURIComponent(d.serial)}" target="_blank" rel="noopener">▶ Ouvrir Android</a>
      </div>`).join('')
    : `<div class="empty">😴 Aucun Android actif pour le moment.<br>Démarrez l'émulateur depuis l'application <b>DroidWeb</b> sur cet ordinateur, puis revenez ici.<br><button class="btn-open" id="btn-refresh">🔁 Rafraîchir</button></div>`;

  return `<!DOCTYPE html>
<html lang="fr"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>DroidWeb — Portail</title>
<style>
:root{--bg:#0a0e1a;--card:rgba(255,255,255,.07);--line:rgba(255,255,255,.14);--txt:#fff;--dim:#ffffff88;--acc:#00897b;--acc2:#3d5afe}
*{box-sizing:border-box}
body{margin:0;font-family:-apple-system,system-ui,'Segoe UI',Roboto,sans-serif;color:var(--txt);
background:radial-gradient(120% 100% at 15% 10%,#1a237e 0%,transparent 55%),radial-gradient(120% 120% at 90% 100%,#311b92 0%,transparent 60%),var(--bg);
min-height:100vh;padding:24px}
.wrap{max-width:680px;margin:0 auto}
header{display:flex;align-items:center;gap:12px;margin-bottom:6px}
.logo{font-size:38px}
h1{margin:0;font-size:26px}
.tag{color:var(--dim);font-size:13px;margin-bottom:22px}
.card{background:var(--card);border:1px solid var(--line);border-radius:22px;padding:22px;margin-bottom:18px;backdrop-filter:blur(8px)}
h2{margin:0 0 12px;font-size:17px}
.hint{color:var(--dim);font-size:13px;line-height:1.6}
.mono{font-family:ui-monospace,monospace;font-size:12px}
.grid{display:grid;grid-template-columns:auto 1fr;gap:18px;align-items:center}
@media(max-width:560px){.grid{grid-template-columns:1fr;justify-items:center}}
.qr{background:#fff;border-radius:16px;padding:10px;width:fit-content}
.qr img{display:block;width:180px;height:180px}
.url{font-family:ui-monospace,monospace;background:#0009;border-radius:10px;padding:10px 12px;word-break:break-all;font-size:15px;cursor:pointer;margin:8px 0}
a.btn{display:inline-block;margin:6px 8px 0 0;padding:11px 20px;border-radius:999px;background:var(--acc);color:#fff;text-decoration:none;font-weight:600}
a.btn.alt{background:var(--acc2)}
.dev{display:flex;align-items:center;justify-content:space-between;gap:14px;background:rgba(255,255,255,.06);border:1px solid var(--line);border-radius:16px;padding:14px 16px;margin-bottom:10px}
@media(max-width:560px){.dev{flex-direction:column;align-items:stretch;text-align:center}}
.dev-name{font-weight:700;font-size:16px}
.dev-sub{color:var(--dim);font-size:13px;margin-top:3px}
.btn-open{display:inline-block;padding:11px 20px;border-radius:999px;background:var(--acc);color:#fff;text-decoration:none;font-weight:700;white-space:nowrap;border:0;font-size:15px;cursor:pointer}
.empty{text-align:center;color:var(--dim);padding:18px 6px;line-height:1.8}
.foot{color:#ffffff55;font-size:11px;text-align:center;margin-top:8px;line-height:1.7}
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
      <a class="btn" href="${wsBase}/" target="_blank" rel="noopener">🖥 Liste complète ws-scrcpy</a>
      ${apkAvailable ? '<a class="btn alt" href="/DroidWeb-Client.apk" download>⬇ App DroidWeb Client (APK)</a>' : ''}
    </div>
  </div>
</div>

<div class="card">
  <h2>▶ Android actifs sur cet ordinateur <span class="hint">(rafraîchi toutes les 4 s)</span></h2>
  <div id="devs">${cards}</div>
</div>

<div class="foot">Ouvrez l'APK téléchargé sur votre téléphone Android pour vous connecter en un appui (scan réseau + tests de puissance).<br>
Si cette page est inaccessible depuis un autre appareil : même Wi-Fi requis, et autorisez « DroidWeb » dans le pare-feu de l'ordinateur.<br>Android est une marque de Google LLC.</div>
</div>
<script>
document.getElementById('u').onclick=function(){navigator.clipboard&&navigator.clipboard.writeText(this.textContent)};
async function refresh(){
  try{
    const r=await fetch('/api/devices');const d=await r.json();
    const el=document.getElementById('devs');
    if(!d.devices.length){el.innerHTML='<div class="empty">😴 Aucun Android actif pour le moment.<br>Démarrez l\'émulateur depuis l\'application <b>DroidWeb</b> sur cet ordinateur.<br><button class="btn-open" onclick="refresh()">🔁 Rafraîchir</button></div>';return;}
    const wsBase='http://'+location.hostname+':${P.port}';
    el.innerHTML=d.devices.map(function(x){
      return '<div class="dev"><div class="dev-info"><div class="dev-name">🤖 '+x.model+'</div><div class="dev-sub">'+x.android+(x.battery?' · 🔋 '+x.battery:'')+' · <span class="mono">'+x.serial+'</span></div></div>'+
      '<a class="btn-open" href="'+wsBase+'/#!/action=stream&udid='+encodeURIComponent(x.serial)+'" target="_blank" rel="noopener">▶ Ouvrir Android</a></div>';
    }).join('');
  }catch(e){}
}
setInterval(refresh,4000);
</script></body></html>`;
}

async function handle(req, res) {
  const host = req.headers.host || `localhost:${P.portalPort}`;
  const url = new URL(req.url, `http://${host}`);

  if (url.pathname === '/healthz') {
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('ok');
    return;
  }

  if (url.pathname === '/api/devices') {
    try {
      const devices = await listDevices();
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ devices, port: P.port }));
    } catch (e) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: e.message, devices: [] }));
    }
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

  // Page portail
  try {
    const devices = await listDevices();
    const selfUrl = `http://${host}/`;
    const qrDataUrl = await QRCode.toDataURL(selfUrl, { margin: 1, width: 360 }).catch(() => '');
    const html = portalPage(host, devices, qrDataUrl, !!(clientApkPath && fs.existsSync(clientApkPath)));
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
    server = http.createServer((req, res) => { handle(req, res).catch((e) => { try { res.writeHead(500); res.end(String(e)); } catch {} }); });
    server.on('error', reject);
    server.listen(P.portalPort, '0.0.0.0', () => {
      const addr = server.address();
      resolve(addr);
    });
  });
}

function stop() {
  return new Promise((resolve) => {
    if (!server) return resolve();
    server.close(() => { server = null; resolve(); });
    setTimeout(() => { try { server && server.close(); } catch {} server = null; resolve(); }, 1500).unref();
  });
}

module.exports = { start, stop, listDevices, setClientApkPath };
