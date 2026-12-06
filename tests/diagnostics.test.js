'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { kvmAccessible } = require('../src/main/benchmark');
const { recommend, verdict } = require('../src/main/recommend');
const { run } = require('../src/main/installer');
const { isPrivateIP, allowPairInfo } = require('../src/main/networkPolicy');

test('KVM: accessSync qui réussit (retourne undefined) signifie accessible', () => {
  const fileSystem = {
    constants: { R_OK: 4, W_OK: 2 },
    existsSync: () => true,
    accessSync: () => undefined,
  };
  assert.equal(kvmAccessible(fileSystem), true);
});

test('KVM inaccessible si absent ou si accessSync lance une exception', () => {
  const missing = { constants: { R_OK: 4, W_OK: 2 }, existsSync: () => false, accessSync: () => undefined };
  const denied = { constants: { R_OK: 4, W_OK: 2 }, existsSync: () => true, accessSync: () => { throw new Error('EACCES'); } };
  assert.equal(kvmAccessible(missing), false);
  assert.equal(kvmAccessible(denied), false);
});

test('les recommandations ne dupliquent pas Android 11 et ne conseillent pas Android 10', () => {
  const bench = { platform: 'linux', arch: 'x64', diskFreeGB: 1, ramTotalGB: 1, virtualization: { available: true } };
  const options = recommend(bench);
  assert.equal(options.filter((item) => item.api === 30).length, 1);
  assert.match(verdict(bench, options).texte, /Android 11\+/);
  assert.doesNotMatch(verdict(bench, options).texte, /Android 10/);
});

test('pairinfo refuse toute socket publique ou absente, même sans en-tête proxy', () => {
  assert.equal(allowPairInfo('203.0.113.20', ''), false);
  assert.equal(allowPairInfo('', ''), false);
  assert.equal(allowPairInfo('192.168.1.12', ''), true);
  assert.equal(allowPairInfo('::ffff:10.0.0.4', ''), true);
  assert.equal(isPrivateIP('2001:4860:4860::8888'), false);
});

test('pairinfo refuse les sockets loopback utilisées par les tunnels SSH publics', () => {
  assert.equal(allowPairInfo('127.0.0.1', ''), false);
  assert.equal(allowPairInfo('::1', ''), false);
  assert.equal(allowPairInfo('::ffff:127.0.0.1', ''), false);
  assert.equal(allowPairInfo('192.168.1.12', ''), true);
});

test('pairinfo rejette un en-tête Cloudflare indiquant une origine publique', () => {
  assert.equal(allowPairInfo('192.168.1.12', '198.51.100.4'), false);
  assert.equal(allowPairInfo('192.168.1.12', '192.168.1.45'), true);
});

test('state.json et le dossier DroidWeb sont privés sous POSIX', { skip: process.platform === 'win32' }, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'droidweb-state-test-'));
  try {
    const source = [
      "const os = require('node:os');",
      "os.homedir = () => process.env.DROIDWEB_TEST_HOME;",
      "const fs = require('node:fs');",
      "const { P, ensureDirs, saveState } = require('./src/main/paths');",
      'ensureDirs(); saveState({ testOnly: true });',
      "console.log((fs.statSync(P.root).mode & 0o777).toString(8) + ' ' + (fs.statSync(P.state).mode & 0o777).toString(8));",
    ].join('\n');
    const modes = execFileSync(process.execPath, ['-e', source], {
      cwd: path.resolve(__dirname, '..'),
      env: { ...process.env, DROIDWEB_TEST_HOME: home },
      encoding: 'utf8',
    }).trim();
    assert.equal(modes, '700 600');
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('le résolveur accepte les extensions APK en majuscules comme la liste', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'droidweb-apk-test-'));
  try {
    const source = [
      "const os = require('node:os');",
      "os.homedir = () => process.env.DROIDWEB_TEST_HOME;",
      "const fs = require('node:fs');",
      "const path = require('node:path');",
      "const { P, ensureDirs } = require('./src/main/paths');",
      "ensureDirs(); const apk = path.join(P.apks, 'Sample.APK'); fs.writeFileSync(apk, 'test');",
      "const { resolveLocalApk } = require('./src/main/apkManager');",
      "console.log(resolveLocalApk('Sample.APK') === fs.realpathSync(apk));",
    ].join('\n');
    const result = execFileSync(process.execPath, ['-e', source], {
      cwd: path.resolve(__dirname, '..'),
      env: { ...process.env, DROIDWEB_TEST_HOME: home },
      encoding: 'utf8',
    }).replace(/\u001b\[[0-9;]*m/g, '').trim();
    assert.equal(result, 'true');
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('les sélecteurs et curseurs UI ont un nom accessible', () => {
  const html = fs.readFileSync(path.join(__dirname, '../src/renderer/index.html'), 'utf8');
  for (const id of ['sel-api', 'sel-ram', 'sel-avd']) {
    assert.match(html, new RegExp(`<select id="${id}"[^>]*aria-label="[^"]+"`));
  }
  for (const id of ['qvBitrate', 'qvMaxFps', 'qvMaxSize', 'qvIFrame', 'qvZoom']) {
    assert.match(html, new RegExp(`<label for="${id}">`));
  }
});

test('le renderer ne compose pas de HTML avec des données dynamiques et utilise le proxy HTTPS', () => {
  const renderer = fs.readFileSync(path.join(__dirname, '../src/renderer/app.js'), 'utf8');
  const htmlAssignments = renderer.split('\n').filter((line) => line.includes('.innerHTML ='));
  for (const line of htmlAssignments) {
    assert.doesNotMatch(line, /`|\$\{|\.map\(|\+\s*(?:e\.message|a\.|p\.|d\.)/);
  }
  assert.match(renderer, /portalUrl\.origin\}\/ws-scrcpy/);
  assert.match(renderer, /ws: `\$\{streamWs\}\?action=goog-device-list/);
  assert.doesNotMatch(renderer, /http:\/\/\$\{info\.ip[^\n]*:8000/);
});

test('le portail rend le serial de dernière session avec des nœuds texte', () => {
  const portal = fs.readFileSync(path.join(__dirname, '../src/main/webPortal.js'), 'utf8');
  const start = portal.indexOf('function refreshLinks(){');
  const end = portal.indexOf('\nfunction ', start + 1);
  assert.notEqual(start, -1);
  assert.notEqual(end, -1);
  const refreshLinks = portal.slice(start, end);
  assert.doesNotMatch(refreshLinks, /innerHTML|querySelector\([^\n]*\+\s*last/);
  assert.match(refreshLinks, /link\.textContent\s*=\s*['"].*last/);
  assert.match(portal, /ws:STREAM_WS\+'\?action=goog-device-list/);
  assert.doesNotMatch(portal, /ws:STREAM_WS\+'\/\?action=goog-device-list/);
});

test('run() transmet cwd au processus enfant', async () => {
  const result = await run(process.execPath, ['-p', 'process.cwd()'], { cwd: os.tmpdir(), timeout: 3000 });
  assert.equal(result.code, 0);
  assert.equal(result.out.trim(), os.tmpdir());
});

test('run() termine une commande qui dépasse le timeout et retourne le code dédié', async () => {
  const result = await run(process.execPath, ['-e', 'setTimeout(() => {}, 5000)'], { timeout: 100 });
  assert.equal(result.code, -2);
  assert.match(result.out, /timed out after 100 ms/);
});
