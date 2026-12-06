'use strict';
/* DroidWeb — logique de l'interface */
const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const fmtGB = (n) => (n === null || n === undefined ? '?' : n.toFixed(1).replace('.', ',') + ' Go');
const fmtSize = (b) => (b > 1e6 ? (b / 1e6).toFixed(1) + ' Mo' : (b / 1e3).toFixed(0) + ' Ko');
// Table API → nom commercial (le calcul api-19 est faux à partir d'API 32 : 32 = 12L, pas 13)
const ANDROID_NAMES = { 30: 'Android 11', 31: 'Android 12', 32: 'Android 12L', 33: 'Android 13', 34: 'Android 14', 35: 'Android 15', 36: 'Android 16' };
const androidName = (api) => (api && ANDROID_NAMES[api]) || (api ? `Android (API ${api})` : 'Android ?');

// ---------- Navigation ----------
function showPage(name) {
  $$('.nav').forEach((x) => x.classList.toggle('active', x.dataset.page === name));
  $$('.page').forEach((x) => x.classList.toggle('active', x.id === 'page-' + name));
  window.droid.uiPage(name);
  if (name === 'emulator') { refreshEmu(); initEmuPair(); }
  if (name === 'portal') { refreshPortal(); initBle(); }
  if (name === 'console') refreshConsole();
  if (name === 'apks') { refreshApks(); refreshApps(); }
  if (name === 'settings') { refreshSettings(); refreshAudioState(); }
}
$$('.nav').forEach((b) => b.addEventListener('click', () => showPage(b.dataset.page)));

// ---------- Logs ----------
function appendLog(el, msg) {
  el.textContent += msg + '\n';
  el.scrollTop = el.scrollHeight;
}
window.droid.onLog(({ msg }) => {
  appendLog($('#install-log'), msg);
  appendLog($('#emu-log'), msg);
  const c = $('#console-applog'); if (c) appendLog(c, msg);
});
window.droid.onProgress(({ pct, msg }) => {
  $('#install-progress-wrap').classList.remove('hidden');
  if (typeof pct === 'number') $('#install-progress').style.width = pct + '%';
  if (msg) $('#install-progress-msg').textContent = msg;
});

// ---------- Tableau de bord ----------
const STATUS_LABEL = {
  recommande: '✅ Recommandé',
  possible: '⚠️ Possible mais lent',
  deconseille: '❌ Trop gourmand',
  indisponible: '🚫 Indisponible ici',
};

async function runBench() {
  const { benchmark: b, recommandations, verdict: v } = await window.droid.benchmark();
  $('#m-cpu').textContent = b.cpuModel;
  $('#m-cpu-sub').textContent = b.cores + ' cœurs · ' + (b.arch === 'arm64' ? 'ARM64' : b.arch);
  $('#m-bench').textContent = b.benchMs ? b.benchMs + ' ms' : 'n/d';
  $('#m-ram').textContent = fmtGB(b.ramTotalGB);
  $('#m-ram-sub').textContent = fmtGB(b.ramFreeGB) + ' libres';
  $('#m-disk').textContent = fmtGB(b.diskFreeGB);
  $('#m-virt').textContent = b.virtualization.available ? '✔ Disponible' : '✘ Indisponible';
  $('#m-virt-sub').textContent = b.virtualization.detail;
  $('#m-os').textContent = { darwin: 'macOS', win32: 'Windows', linux: 'Linux' }[b.platform] + ' ' + b.osRelease;
  $('#m-os-sub').textContent = b.hostname;

  const vd = $('#verdict');
  vd.className = 'verdict show ' + v.niveau;
  vd.replaceChildren();
  const verdictLabel = document.createElement('b');
  verdictLabel.textContent = 'Verdict :';
  vd.append(verdictLabel, document.createTextNode(' ' + v.texte));

  const list = $('#reco-list');
  list.innerHTML = '';
  for (const r of recommandations) {
    const div = document.createElement('div');
    div.className = 'reco ' + r.status;
    const badge = document.createElement('span');
    badge.className = 'badge';
    badge.textContent = STATUS_LABEL[r.status] || '';
    const details = document.createElement('div');
    const name = document.createElement('div');
    name.className = 'r-name';
    name.append(document.createTextNode(`${r.name} `));
    const hint = document.createElement('span');
    hint.className = 'hint';
    hint.style.display = 'inline';
    hint.textContent = `API ${r.api} · image ${r.imageArch}`;
    name.appendChild(hint);
    const reasons = document.createElement('div');
    reasons.className = 'r-reasons';
    reasons.textContent = r.reasons.join(' · ');
    details.append(name, reasons);
    div.append(badge, details);
    list.appendChild(div);
  }

  // Remplit le sélecteur d'installation (recommandé d'abord)
  const sel = $('#sel-api');
  sel.innerHTML = '';
  const ordered = [...recommandations].sort((a, b2) =>
    ({ recommande: 0, possible: 1, deconseille: 2, indisponible: 3 }[a.status] - { recommande: 0, possible: 1, deconseille: 2, indisponible: 3 }[b2.status]) || b2.api - a.api);
  for (const r of ordered) {
    const o = document.createElement('option');
    o.value = JSON.stringify({ api: r.api, imageArch: r.imageArch });
    o.textContent = `${r.name} — ${STATUS_LABEL[r.status]}`;
    o.disabled = r.status === 'indisponible';
    sel.appendChild(o);
  }
  const updateInfo = () => {
    const r = ordered[sel.selectedIndex];
    $('#sel-api-info').textContent = r ? r.reasons.join(' · ') : '';
  };
  sel.onchange = updateInfo;
  updateInfo();
}
$('#btn-rebench').addEventListener('click', runBench);

// ---------- Installation ----------
$('#btn-install').addEventListener('click', async () => {
  const sel = JSON.parse($('#sel-api').value);
  const imageType = document.querySelector('input[name="imgtype"]:checked').value;
  const ramMB = parseInt($('#sel-ram').value, 10);
  const alternatives = [];
  if ($('#alt-fdroid').checked) alternatives.push('fdroid');
  if ($('#alt-aurora').checked) alternatives.push('aurora');
  $('#btn-install').disabled = true;
  $('#install-log').textContent = '';
  try {
    await window.droid.install({ api: sel.api, imageType, imageArch: sel.imageArch, ramMB, alternatives });
    alert('✅ Installation terminée ! Rendez-vous dans l\'onglet « Émulateur » pour démarrer Android.');
  } catch (e) {
    appendLog($('#install-log'), '❌ ERREUR : ' + e.message);
  } finally {
    $('#btn-install').disabled = false;
  }
});

// ---------- Émulateur ----------

// ---------- Onglet Émulateur : appareils appairés + appairage BLE/Wi-Fi ----------
let emuPairedSel = localStorage.getItem('droidweb.emuPairedSel') || '';
async function refreshEmuPaired() {
  const box = $('#emu-paired'); if (!box) return;
  let list = [];
  try { list = await window.droid.portalPaired(); } catch {}
  box.replaceChildren();
  if (!list.length) { box.textContent = 'Aucun appareil appairé — appairez un téléphone par Bluetooth ou Wi-Fi ci-dessous.'; return; }
  for (const p of list) {
    const selected = p.deviceId === emuPairedSel;
    const card = document.createElement('div');
    card.className = 'hint';
    card.dataset.pid = p.deviceId;
    card.style.cssText = 'cursor:pointer;border:1px solid var(--line,#2a3350);border-radius:10px;padding:8px 10px;margin:4px 0;';
    if (selected) {
      card.style.background = 'rgba(16,185,129,.18)';
      card.style.borderColor = '#10b981';
    }
    const name = document.createElement('b');
    name.textContent = p.name || 'Appareil';
    card.append(document.createTextNode('🔑 '), name, document.createTextNode(` — appairé le ${new Date(p.since).toLocaleString()}`));
    if (p.lastSeen) card.append(document.createTextNode(`, vu le ${new Date(p.lastSeen).toLocaleString()}`));
    if (selected) {
      const selectedLabel = document.createElement('b');
      selectedLabel.textContent = ' — ✅ sélectionné';
      card.appendChild(selectedLabel);
    }
    box.appendChild(card);
  }
  box.querySelectorAll('[data-pid]').forEach(el => el.onclick = () => {
    emuPairedSel = el.dataset.pid; localStorage.setItem('droidweb.emuPairedSel', emuPairedSel); refreshEmuPaired();
  });
}
async function initEmuPair() {
  const bb = $('#emu-ble-btn'), bw = $('#emu-wifi-btn'), bs = $('#emu-ble-state');
  if (!bb) return;
  const upd = async () => {
    const st = await window.droid.bleStatus();
    if (bs) {
      if (st.ok) bs.textContent = '🟢 Annonce Bluetooth active — détectez ce Mac depuis l\'app téléphone (🔵 Appairer par Bluetooth).';
      else if (st.error) bs.textContent = '⚠ Annonce inactive — ' + st.error + (st.error.includes('4') || st.error.includes('unauthorized') ? ' Autorisez Bluetooth pour DroidWebBLE dans Réglages macOS → Confidentialité et sécurité → Bluetooth.' : '');
      else bs.textContent = 'Annonce Bluetooth inactive.';
    }
    if (bb) bb.textContent = st.ok ? '⏹ Arrêter l\'annonce Bluetooth' : '🔵 Appairer par Bluetooth';
  };
  upd();
  bb.onclick = async () => { const st = await window.droid.bleStatus(); if (st.ok) { await window.droid.bleStop(); } else { await window.droid.bleStart(); } upd(); };
  bw.onclick = async () => { try { const info = await window.droid.openWelcome(); $('#server-url').textContent = info.url; $('#qr-img').src = info.qrData; $('#qr-card').classList.remove('hidden'); $('#qr-card').scrollIntoView({ behavior: 'smooth' }); } catch (e) {} };
}

async function refreshEmu() {
  refreshNetMode();
  const s = await window.droid.emuStatus();
  $('#status-pill').textContent = s.emulatorRunning ? 'Émulateur en marche' : 'Émulateur arrêté';
  $('#status-pill').className = 'pill ' + (s.emulatorRunning ? 'pill-on' : 'pill-off');
  $('#emu-state').textContent = s.emulatorRunning
    ? (s.serverRunning ? '🟢 Android + interface web en marche (port ' + s.port + ')' : '🟡 Android démarre, interface web en cours…')
    : '🔴 Android arrêté';
  const glabel = (t) => t === 'google_apis' ? 'avec Google' : t === 'google_apis_playstore' ? 'avec Google + Play Store' : t === 'default' ? 'sans Google (AOSP)' : (t ? `image ${t}` : 'image inconnue');
  const cur = s.avds && s.avds.find((a) => a.name === s.avd);
  $('#emu-avd').textContent = s.avd ? `Appareil lancé : ${s.avd}${cur ? ` — ${androidName(cur.api)} (API ${cur.api}) — ${glabel(cur.imageType)}` : ''}` : 'Aucun appareil installé pour le moment.';
  const sel = $('#sel-avd');
  if (s.avds && s.avds.length) {
    sel.innerHTML = '';
    for (const a of s.avds) {
      const o = document.createElement('option');
      o.value = a.name;
      o.textContent = `${a.name} — ${androidName(a.api)} (API ${a.api}) — ${glabel(a.imageType)}${a.api && a.api < 30 ? ' ⚠ non supporté (encodeur cassé, écran blanc) — Android 11+ requis' : ''}`;
      if (a.api && a.api < 30) o.disabled = true;
      if (a.name === s.avd) o.selected = true;
      sel.appendChild(o);
    }
    sel.onchange = () => window.droid.avdsSelect(sel.value);
  } else { sel.innerHTML = '<option value="">aucun appareil installé</option>'; }
  $('#qr-card').classList.toggle('hidden', !s.serverRunning);
  refreshEmuPaired();
}
$('#btn-start').addEventListener('click', async () => {
  $('#btn-start').disabled = true;
  $('#emu-log').textContent = '';
  try {
    await window.droid.emuStart();
    const info = await window.droid.openWelcome();
    $('#server-url').textContent = info.url;
    $('#qr-img').src = info.qrData;
    $('#qr-card').classList.remove('hidden');
  } catch (e) { appendLog($('#emu-log'), '❌ ' + e.message); }
  await refreshEmu();
  $('#btn-start').disabled = false;
});
$('#btn-stop').addEventListener('click', async () => { await window.droid.emuStop(); await refreshEmu(); });
$('#btn-open-browser').addEventListener('click', () => window.droid.openBrowser());
$('#btn-preview').addEventListener('click', async () => {
  const b = $('#btn-preview');
  b.disabled = true;
  try {
    const r = await window.droid.previewOpen();
    const el = $('#emu-state');
    if (r && r.ok) el.textContent = `👁 Aperçu local ouvert (adb, hors réseau, appareil ${r.udid}) — si l'image bouge ici, l'émulateur marche ; utilisez le bouton 🧪 de la fenêtre pour tester l'encodeur vidéo. Le souci réseau/téléphone se réglera ensuite.`;
    else el.textContent = `👁 Aperçu impossible : ${r && r.error ? r.error : 'erreur inconnue'}`;
  } finally { b.disabled = false; }
});
$('#btn-open-welcome').addEventListener('click', async () => {
  const info = await window.droid.openWelcome();
  $('#server-url').textContent = info.url;
  $('#qr-img').src = info.qrData;
  $('#qr-card').classList.remove('hidden');
});
$('#server-url').addEventListener('click', (e) => { navigator.clipboard.writeText(e.target.textContent); });

// ---------- Portail navigateur ----------
let portalInfoCache = null;
async function refreshPortal() {
  try {
    const info = await window.droid.portalInfo();
    portalInfoCache = info;
    // État du tunnel Internet (lecture seule ici ; le QR est mis en cache au clic sur Activer)
    try {
      const ts = await window.droid.tunnelStatus();
      $('#tunnel-state').textContent = ts.active ? ('🟢 actif' + (ts.via ? ' via ' + (ts.via === 'sshrun' ? 'SSH localhost.run' : 'Cloudflare') : '')) : 'inactif';
      $('#btn-tunnel').textContent = ts.active ? '⏹ Désactiver l\'accès Internet' : '🌍 Activer l\'accès Internet';
      if (ts.active && ts.url) {
        $('#tunnel-info').classList.remove('hidden');
        $('#tunnel-url').textContent = ts.url;
      } else if (!ts.active) {
        $('#tunnel-info').classList.add('hidden');
      }
    } catch {}
    $('#portal-url').textContent = info.url;
    $('#portal-local').textContent = info.localUrl;
    if (info.qrData) $('#portal-qr').src = info.qrData;
    if (info.pairQr) $('#portal-pair-qr').src = info.pairQr;
    $('#portal-pair-payload').textContent = info.pairPayload || '';
    $('#portal-token').textContent = info.token || '';
    $('#portal-fp').textContent = info.fp || '';
    // Journal des connexions (tentatives / actifs / déconnexions)
    try {
      const cl = await window.droid.portalClients();
      const active = $('#clients-active');
      active.replaceChildren();
      if (cl.active.length) {
        active.append(document.createTextNode('🟢 Connectés maintenant :'));
        for (const a of cl.active) {
          const line = document.createElement('div');
          line.textContent = `  • ${a.ip} — ${a.via} — depuis ${new Date(a.since).toLocaleTimeString()}`;
          active.appendChild(line);
        }
      } else active.textContent = 'Aucun client connecté actuellement.';
      const icone = { 'en-cours': '🟡', ok: '🟢', err: '❌', deco: '⚫', info: 'ℹ️' };
      $('#clients-log').textContent = cl.log.slice().reverse().map(e =>
        `${new Date(e.t).toLocaleTimeString()}  ${icone[e.status] || 'ℹ️'} ${e.event}  (${e.ip}${e.detail ? ' — ' + e.detail : ''}${e.reason ? ' ⚠ ' + e.reason : ''})`
      ).join('\n') || '—';
    } catch {}
    const devs = await window.droid.portalDevices();
    const el = $('#portal-devices');
    el.innerHTML = '';
    if (!devs.length) {
      el.innerHTML = '<div class="hint">😴 Aucun Android actif — démarrez l\'émulateur dans l\'onglet « ▶️ Émulateur ».</div>';
    } else {
      for (const d of devs) {
        const div = document.createElement('div');
        div.className = 'apk-item';
        const label = document.createElement('span');
        label.className = 'a-name';
        label.append(document.createTextNode(`🤖 ${d.model || 'Android'}`), document.createElement('br'));
        const sub = document.createElement('span');
        sub.className = 'a-size';
        sub.textContent = `${d.android || ''}${d.battery ? ' · 🔋 ' + d.battery : ''} · ${d.serial}`;
        label.appendChild(sub);
        const b = document.createElement('button');
        b.className = 'mini launch';
        b.textContent = '▶ Ouvrir';
        b.onclick = () => {
          const portalUrl = new URL(info.url);
          const token = portalUrl.searchParams.get('token') || info.token || '';
          const wsBase = `${portalUrl.origin}/ws-scrcpy`;
          const streamWs = `${portalUrl.origin.replace(/^https:/, 'wss:')}/stream`;
          const params = new URLSearchParams({
            action: 'stream', udid: d.serial, player: 'broadway',
            ws: `${streamWs}?action=goog-device-list&token=${encodeURIComponent(token)}`,
            fitToScreen: '1',
          });
          window.open(`${wsBase}/?token=${encodeURIComponent(token)}#!${params.toString()}`, '_blank', 'noopener');
        };
        div.appendChild(label);
        div.appendChild(b);
        el.appendChild(div);
      }
    }
  } catch (e) {
    const warning = document.createElement('div');
    warning.className = 'hint';
    warning.textContent = `⚠ ${e && e.message ? e.message : String(e)}`;
    $('#portal-devices').replaceChildren(warning);
  }
}
$('#btn-portal-open').addEventListener('click', () => window.droid.portalOpen());
$('#btn-portal-copy').addEventListener('click', async () => {
  const info = portalInfoCache || await window.droid.portalInfo();
  navigator.clipboard.writeText(info.url);
  $('#btn-portal-copy').textContent = '✔ Copié !';
  setTimeout(() => { $('#btn-portal-copy').textContent = '📋 Copier le lien'; }, 1500);
});
$('#portal-url').addEventListener('click', (e) => { navigator.clipboard.writeText(e.target.textContent); });
setInterval(() => { if ($('#page-portal').classList.contains('active')) refreshPortal(); }, 5000);

// ---------- Console (connexions en direct) ----------

// ---------- Annonce Bluetooth (bouton dans l'onglet Portail) ----------
let bleWired = false;
async function initBle() {
  if (bleWired) return; bleWired = true;
  const bs = $('#ble-status');
  const updBle = async () => {
    const st = await window.droid.bleStatus();
    if (!bs) return;
    if (st.ok) bs.textContent = '🟢 Annonce Bluetooth active — détectable depuis l\'app téléphone.';
    else if (st.error) bs.textContent = '⚠ Annonce Bluetooth inactive — ' + st.error + (st.error.includes('4') || st.error.includes('unauthorized') ? ' Autorisez Bluetooth pour DroidWebBLE dans Réglages macOS → Confidentialité et sécurité → Bluetooth.' : '');
    else bs.textContent = 'Annonce inactive.';
  };
  updBle();
  const g1 = $('#btn-goto-portal-ble'), g2 = $('#btn-goto-portal-ble2');
  if (g1) g1.onclick = () => showPage('portal');
  if (g2) g2.onclick = () => showPage('portal');
  const b1 = $('#ble-start'), b2 = $('#ble-stop');
  if (b1) b1.onclick = async () => { const r = await window.droid.bleStart(); if (bs) bs.textContent = r.ok ? '🟢 Annonce Bluetooth démarrée.' : '❌ ' + (r.error || 'indisponible — lancez l\'app, cliquez, puis acceptez la demande macOS « Autoriser Bluetooth » si elle apparaît.'); };
  if (b2) b2.onclick = async () => { await window.droid.bleStop(); updBle(); };
}

async function refreshConsole() {
  try {
    // Appareils appairés (clés persistantes)
    try {
      const paired = await window.droid.portalPaired();
      const pairedList = $('#paired-list');
      pairedList.replaceChildren();
      if (paired.length) {
        for (const p of paired) {
          const row = document.createElement('div');
          const name = document.createElement('b');
          name.textContent = p.name || 'Appareil';
          row.append(document.createTextNode('🔑 '), name, document.createTextNode(` — appairé le ${new Date(p.since).toLocaleString()}`));
          if (p.lastSeen) row.append(document.createTextNode(`, vu le ${new Date(p.lastSeen).toLocaleString()}`));
          const forget = document.createElement('button');
          forget.className = 'btn ghost mini';
          forget.dataset.forget = p.deviceId;
          forget.textContent = 'Oublier';
          row.appendChild(forget);
          pairedList.appendChild(row);
        }
      } else pairedList.textContent = 'Aucun appareil appairé — scannez le QR avec un téléphone pour l\'appairer.';
      $$('#paired-list [data-forget]').forEach(b => b.onclick = async () => { await window.droid.portalPaired(b.dataset.forget); refreshConsole(); });
    } catch {}
    const cl = await window.droid.portalClients();
    const consoleActive = $('#console-active');
    consoleActive.replaceChildren();
    if (cl.active.length) {
      for (const a of cl.active) {
        const row = document.createElement('div');
        const ip = document.createElement('b');
        ip.textContent = a.ip;
        row.append(document.createTextNode('🖥 '), ip, document.createTextNode(` — ${a.via} — depuis ${new Date(a.since).toLocaleTimeString()}`));
        consoleActive.appendChild(row);
      }
    } else consoleActive.textContent = 'Aucun client connecté actuellement.';
    const icone = { 'en-cours': '🟡', ok: '🟢', err: '❌', deco: '⚫', info: 'ℹ️' };
    $('#console-log').textContent = cl.log.slice().reverse().map(e =>
      `${new Date(e.t).toLocaleTimeString()}  ${icone[e.status] || 'ℹ️'} ${e.event}  (${e.ip}${e.detail ? ' — ' + e.detail : ''}${e.reason ? ' ⚠ ' + e.reason : ''})`
    ).join('\n') || '—';
  } catch {}
}
setInterval(() => { if ($('#page-console').classList.contains('active')) refreshConsole(); }, 4000);

// ---------- Tunnel Internet (sélecteur Wi-Fi / Internet dans l'onglet Émulateur) ----------
async function refreshNetMode() {
  try {
    const ts = await window.droid.tunnelStatus();
    const radio = document.querySelector('input[name="netmode"]:checked');
    // Ne pas écraser le choix de l'utilisateur pendant la création du tunnel
    if (ts.active && radio && radio.value !== 'internet') radio.checked = false, document.querySelector('input[name="netmode"][value="internet"]').checked = true;
    if (!ts.active && radio && radio.value === 'internet' && $('#tunnel-state').textContent.includes('⏳')) return; // création en cours
    $('#tunnel-state').textContent = ts.active ? ('🟢 actif' + (ts.via ? ' via ' + (ts.via === 'sshrun' ? 'SSH localhost.run' : 'Cloudflare') : '')) : 'inactif';
    $('#btn-tunnel').textContent = ts.active ? '⏹ Désactiver l\'accès Internet' : '🌍 Activer l\'accès Internet';
    $('#btn-tunnel').disabled = $('#tunnel-state').textContent.includes('⏳');
    if (ts.active && ts.url) {
      $('#tunnel-info').classList.remove('hidden');
      $('#tunnel-url').textContent = ts.url;
    } else if (!ts.active) {
      $('#tunnel-info').classList.add('hidden');
    }
  } catch {}
}
async function setInternetMode(on) {
  const radio = document.querySelector('input[name="netmode"][value="internet"]');
  if (on) {
    if (radio) radio.checked = true;
    $('#btn-tunnel').disabled = true;
    $('#tunnel-state').textContent = '⏳ création du tunnel Cloudflare…';
    try {
      const mode = ($('#sel-tunnel-mode') && $('#sel-tunnel-mode').value) || 'auto';
      const r = await window.droid.tunnelStart(mode);
      if (r && r.url) {
        $('#tunnel-info').classList.remove('hidden');
        $('#tunnel-url').textContent = r.url;
        if (r.pairQr) $('#tunnel-qr').src = r.pairQr;
      }
    } catch (e) {
      $('#tunnel-state').textContent = '❌ ' + (e.message || 'échec du tunnel');
      const wifi = document.querySelector('input[name="netmode"][value="wifi"]');
      if (wifi) wifi.checked = true;
    }
    $('#btn-tunnel').disabled = false;
  } else {
    const wifi = document.querySelector('input[name="netmode"][value="wifi"]');
    if (wifi) wifi.checked = true;
    await window.droid.tunnelStop();
  }
  refreshNetMode();
}
document.querySelectorAll('input[name="netmode"]').forEach((r) => {
  r.addEventListener('change', () => { if (r.checked) setInternetMode(r.value === 'internet'); });
});
$('#btn-tunnel').addEventListener('click', async () => {
  const ts = await window.droid.tunnelStatus();
  await setInternetMode(!ts.active);
});
$('#btn-tunnel-copy').addEventListener('click', () => {
  const u = $('#tunnel-url').textContent;
  if (u) { navigator.clipboard.writeText(u).catch(() => {}); }
});

// ---------- APK ----------
async function refreshApks() {
  const list = await window.droid.apkList();
  const el = $('#apk-list');
  el.innerHTML = '';
  if (!list.length) { el.innerHTML = '<div class="hint">Aucun APK déposé pour le moment.</div>'; return; }
  for (const a of list) {
    const div = document.createElement('div');
    div.className = 'apk-item';
    const name = document.createElement('span');
    name.className = 'a-name'; name.textContent = `📦 ${a.name}`;
    const size = document.createElement('span');
    size.className = 'a-size'; size.textContent = fmtSize(a.size);
    div.append(name, size);
    const bInstall = document.createElement('button');
    bInstall.className = 'mini launch'; bInstall.textContent = 'Installer';
    bInstall.onclick = async () => { bInstall.disabled = true; const ok = await window.droid.apkInstallOne(a.name); bInstall.textContent = ok ? '✔ Installé' : '✘ Échec'; };
    const bDel = document.createElement('button');
    bDel.className = 'mini un'; bDel.textContent = 'Supprimer';
    bDel.onclick = async () => { await window.droid.apkRemove(a.name); refreshApks(); };
    div.appendChild(bInstall); div.appendChild(bDel);
    el.appendChild(div);
  }
}
async function refreshApps() {
  const el = $('#apps-list');
  el.innerHTML = '<div class="hint">Chargement…</div>';
  try {
    const apps = await window.droid.appsList();
    el.innerHTML = '';
    if (!apps.length) { el.innerHTML = '<div class="hint">Émulateur arrêté ou aucune app tierce installée.</div>'; return; }
    for (const a of apps) {
      const div = document.createElement('div');
      div.className = 'apk-item';
      const name = document.createElement('span');
      name.className = 'a-name'; name.append(document.createTextNode(`🤖 ${a.label}`), document.createElement('br'));
      const packageName = document.createElement('span');
      packageName.className = 'a-size'; packageName.textContent = a.package;
      name.appendChild(packageName);
      const bL = document.createElement('button');
      bL.className = 'mini launch'; bL.textContent = 'Lancer';
      bL.onclick = () => window.droid.appsLaunch(a.package);
      const bU = document.createElement('button');
      bU.className = 'mini un'; bU.textContent = 'Désinstaller';
      bU.onclick = async () => { await window.droid.appsUninstall(a.package); refreshApps(); };
      div.appendChild(bL); div.appendChild(bU);
      el.appendChild(div);
    }
  } catch (e) {
    const warning = document.createElement('div');
    warning.className = 'hint';
    warning.textContent = `⚠ ${e && e.message ? e.message : String(e)}`;
    el.replaceChildren(warning);
  }
}
$('#btn-refresh-apps').addEventListener('click', refreshApps);
$('#btn-pick').addEventListener('click', async () => { await window.droid.apkPick(); refreshApks(); });

const dz = $('#dropzone');
['dragover', 'dragenter'].forEach((ev) => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.add('over'); }));
['dragleave', 'drop'].forEach((ev) => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.remove('over'); }));
dz.addEventListener('drop', async (e) => {
  const files = [...(e.dataTransfer?.files || [])].filter((f) => f.name.toLowerCase().endsWith('.apk'));
  if (files.length) {
    await window.droid.apkAddPaths(files.map((f) => f.path));
    refreshApks();
  }
});

$('#btn-install-client').addEventListener('click', async () => {
  $('#client-status').textContent = 'Installation…';
  try {
    const p = await window.droid.clientApkPath();
    if (!p) { $('#client-status').textContent = '⚠ APK client non embarqué dans cette build.'; return; }
    await window.droid.clientInstall(p);
    $('#client-status').textContent = '✔ DroidWeb Client installé dans Android.';
  } catch (e) { $('#client-status').textContent = '⚠ ' + e.message; }
});

// ---------- Aide / logs ----------
$('#btn-logs-emu').addEventListener('click', async () => { $('#help-log').textContent = await window.droid.logsTail('emulator.err.log') || await window.droid.logsTail('emulator.log'); });
$('#btn-logs-ws').addEventListener('click', async () => { $('#help-log').textContent = await window.droid.logsTail('ws.err.log') || await window.droid.logsTail('ws.log'); });

// ---------- Réglages (persistants, stockage disque) ----------
let currentSettings = null;
async function refreshSettings() {
  try {
    currentSettings = await window.droid.settingsGet();
    const q = currentSettings.quality || { preset: 'auto' };
    $$('#q-presets .preset').forEach((b) => b.classList.toggle('on', b.dataset.preset === q.preset));
    $('#q-sliders').classList.toggle('hidden', q.preset !== 'manuel');
    $('#qvBitrate').value = q.vBitrate || 8; $('#qv-vBitrate').textContent = q.vBitrate || 8;
    $('#qvMaxFps').value = q.vMaxFps || 60; $('#qv-vMaxFps').textContent = q.vMaxFps || 60;
    $('#qvMaxSize').value = q.vMaxSize || 1920; $('#qv-vMaxSize').textContent = q.vMaxSize || 1920;
    $('#qvIFrame').value = q.vIFrame || 5; $('#qv-vIFrame').textContent = q.vIFrame || 5;
    $('#set-audio').checked = currentSettings.emulatorAudio !== false;
    $('#set-autoresume').checked = !!currentSettings.autoResume;
  } catch (e) {}
}
async function saveSettings(patch) {
  currentSettings = await window.droid.settingsSave(patch);
}
$$('#q-presets .preset').forEach((b) => b.addEventListener('click', async () => {
  const quality = { ...(currentSettings?.quality || {}), preset: b.dataset.preset };
  $$('#q-presets .preset').forEach((x) => x.classList.toggle('on', x === b));
  $('#q-sliders').classList.toggle('hidden', quality.preset !== 'manuel');
  await saveSettings({ quality });
}));
[['qvBitrate', 'vBitrate'], ['qvMaxFps', 'vMaxFps'], ['qvMaxSize', 'vMaxSize'], ['qvIFrame', 'vIFrame']].forEach(([id, key]) => {
  $('#' + id).addEventListener('input', async (e) => {
    $('#qv-' + key).textContent = e.target.value;
    const quality = { ...(currentSettings?.quality || {}), preset: 'manuel', [key]: parseInt(e.target.value, 10) };
    $$('#q-presets .preset').forEach((x) => x.classList.toggle('on', x.dataset.preset === 'manuel'));
    $('#q-sliders').classList.remove('hidden');
    await saveSettings({ quality });
  });
});
// Zoom interface (grandes polices)
(async () => {
  try {
    const s = await window.droid.settingsGet();
    const z = Math.round((s.zoom || 1) * 100);
    $('#qvZoom').value = z; $('#qv-zoom').textContent = z;
    if (s.zoom && s.zoom !== 1) await window.droid.uiZoom(s.zoom);
  } catch {}
})();
$('#qvZoom').addEventListener('input', async (e) => {
  const pct = parseInt(e.target.value, 10);
  $('#qv-zoom').textContent = pct;
  await window.droid.uiZoom(pct / 100);
  await saveSettings({ zoom: pct / 100 });
});

$('#set-audio').addEventListener('change', (e) => saveSettings({ emulatorAudio: e.target.checked }));
$('#set-autoresume').addEventListener('change', (e) => saveSettings({ autoResume: e.target.checked }));

async function refreshAudioState() {
  try {
    const a = await window.droid.audioStatus();
    const el = $('#audio-state');
    if (a.running) el.textContent = '🟢 Pont audio ACTIF : le son de l\'Android sort sur le téléphone/navigateur (pas sur cet ordinateur).';
    else if (!a.available) el.textContent = '🟡 Outil audio non embarqué dans cette build.';
    else if (!a.virtualDevice) el.textContent = '🟡 BlackHole non détecté sur cet ordinateur — installez BlackHole 64ch (gratuit) pour envoyer le son vers le téléphone.';
    else el.textContent = '⚪ Pont audio inactif — cochez la case ci-dessus.';
    $('#set-audio-phone').checked = a.running;
  } catch (e) { $('#audio-state').textContent = '⚠ ' + e.message; }
}
$('#set-audio-phone').addEventListener('change', async (e) => {
  if (e.target.checked) { await window.droid.audioStart(); } else { await window.droid.audioStop(); }
  await saveSettings({ audioToPhone: e.target.checked });
  refreshAudioState();
});

// Écran de fermeture « Fermeture de DroidWeb… » (sauvegarde avant de quitter)
window.droid.onClosing(() => { $('#closing-overlay').classList.remove('hidden'); });
window.droid.onEmuAutoStarted(() => { refreshEmu(); refreshPortal(); });

// ---------- Mise à jour intégrée ----------
let pendingUpdate = null;
async function checkUpdate(silent) {
  try {
    const info = await window.droid.updateCheck();
    $('#app-version').textContent = info.current;
    if (info.updateAvailable) {
      pendingUpdate = info;
      $('#update-status').textContent = `Mise à jour : ${info.latest} disponible 🎉`;
      $('#up-latest').textContent = info.latest;
      $('#up-notes').textContent = (info.notes || '').slice(0, 300);
      $('#up-asset').textContent = info.asset ? `Fichier : ${info.asset.name} (${(info.asset.size / 1e6).toFixed(0)} Mo) — remplacée automatiquement à la fermeture.` : '';
      $('#update-banner').classList.remove('hidden');
      if (silent) appendLog($('#emu-log'), `🎉 Mise à jour ${info.latest} disponible.`);
    } else {
      $('#update-status').textContent = `✔ À jour — vous avez la dernière version (${info.current === info.latest ? 'v' + info.current : info.latest})`;
    }
  } catch (e) {
    $('#update-status').textContent = 'Mise à jour : vérif. impossible (hors ligne ?)';
  }
}
$('#btn-check-update').addEventListener('click', () => checkUpdate(false));
$('#btn-dismiss-update').addEventListener('click', () => $('#update-banner').classList.add('hidden'));
$('#btn-install-update').addEventListener('click', async () => {
  if (!pendingUpdate) return;
  $('#btn-install-update').disabled = true;
  $('#btn-install-update').textContent = '⬇️ Téléchargement…';
  $('#up-progress-wrap').classList.remove('hidden');
  try {
    const res = await window.droid.updateInstall(pendingUpdate);
    if (res.ok) {
      $('#btn-install-update').textContent = '✅ Redémarrage…';
      $('#up-asset').textContent = 'Mise à jour téléchargée — l\'application va se fermer, se remplacer, et se relancer.';
    } else {
      $('#btn-install-update').disabled = false;
      $('#btn-install-update').textContent = '⬇️ Télécharger et installer';
      $('#up-asset').textContent = '⚠ ' + (res.reason || 'Échec');
    }
  } catch (e) {
    $('#btn-install-update').disabled = false;
    $('#up-asset').textContent = '⚠ ' + e.message;
  }
});
window.droid.onUpdateAvailable((info) => { pendingUpdate = info; checkUpdate(true); });
window.droid.onUpdateProgress(({ done, total }) => {
  if (total) $('#up-progress').style.width = Math.min(100, (done / total) * 100).toFixed(1) + '%';
});
window.droid.onUpdateReady(() => { $('#btn-install-update').textContent = '✅ Redémarrage…'; });

// ---------- Init ----------
runBench();
refreshEmu();
refreshPortal();
initBle();
initEmuPair();
checkUpdate(true);
(async () => { // restaure la dernière page ouverte (persistance)
  try {
    const s = await window.droid.settingsGet();
    if (s.lastPage && document.getElementById('page-' + s.lastPage)) showPage(s.lastPage);
  } catch {}
})();
