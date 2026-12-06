'use strict';
// Benchmark de la machine hôte : CPU, RAM, disque, virtualisation matérielle.
// Module Node pur (testable sans Electron via cli.js).
const os = require('os');
const fs = require('fs');
const { execSync } = require('child_process');
const { Worker } = require('worker_threads');

function sh(cmd) {
  try {
    return execSync(cmd, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 15000 }).trim();
  } catch {
    return '';
  }
}

function cpuBenchMs() {
  // 30 millions d'opérations dans un worker pour ne pas bloquer la boucle d'événements.
  return new Promise((resolve) => {
    const code = `
      const { parentPort, workerData } = require('worker_threads');
      let x = 0;
      for (let i = 0; i < workerData.n; i++) { x += (i * 3) % 7; x ^= (x << 1); }
      parentPort.postMessage(x);
    `;
    let done = false;
    const finish = (v) => { if (!done) { done = true; resolve(v); } };
    try {
      const w = new Worker(code, { eval: true, workerData: { n: 30000000 } });
      const t0 = Date.now();
      w.on('message', () => { finish(Date.now() - t0); w.terminate(); });
      w.on('error', () => finish(null));
      setTimeout(() => { finish(Date.now() - t0); w.terminate(); }, 30000);
    } catch {
      finish(null);
    }
  });
}

function kvmAccessible(fileSystem = fs) {
  try {
    if (!fileSystem.existsSync('/dev/kvm')) return false;
    fileSystem.accessSync('/dev/kvm', fileSystem.constants.R_OK | fileSystem.constants.W_OK);
    return true;
  } catch { return false; }
}

function detectVirtualization(platform, arch) {
  if (platform === 'darwin') {
    if (arch === 'arm64') {
      const hv = sh('sysctl -n kern.hv_support') === '1';
      return { available: hv, detail: hv ? 'Hypervisor.framework disponible (Apple Silicon)' : 'Hypervisor.framework indisponible' };
    }
    const feats = sh('sysctl -n machdep.cpu.features');
    const vmx = feats.includes('VMX');
    return { available: vmx, detail: vmx ? 'VT-x détecté (Intel)' : 'VT-x non détecté — activez la virtualisation dans le BIOS' };
  }
  if (platform === 'linux') {
    const ok = kvmAccessible();
    const flag = sh("grep -m1 -oE 'vmx|svm' /proc/cpuinfo");
    if (ok) return { available: true, detail: 'KVM disponible (/dev/kvm)' };
    return {
      available: false,
      detail: flag
        ? `Virtualisation CPU présente (${flag}) mais /dev/kvm inaccessible — installez qemu-kvm et ajoutez l'utilisateur au groupe kvm`
        : 'Aucune virtualisation CPU détectée (VT-x/AMD-V) — activez-la dans le BIOS',
    };
  }
  if (platform === 'win32') {
    const hv = sh('powershell -NoProfile -Command "(Get-CimInstance Win32_ComputerSystem).HyperVPresent"').toLowerCase().includes('true');
    const feat = sh('powershell -NoProfile -Command "(Get-WindowsOptionalFeature -Online -FeatureName HypervisorPlatform).State"');
    if (hv) return { available: true, detail: 'Hyper-V présent (WHPX utilisable par l\'émulateur)' };
    if (feat === 'Enabled') return { available: true, detail: 'HypervisorPlatform activé' };
    return { available: false, detail: 'Hyper-V / HypervisorPlatform non activé — l\'émulateur Windows l\'active automatiquement si possible, sinon activez VT-x/AMD-V dans le BIOS' };
  }
  return { available: false, detail: 'Plateforme inconnue' };
}

async function runBenchmark() {
  const platform = process.platform;
  const arch = process.arch;
  let cpuModel = (os.cpus()[0] && os.cpus()[0].model) || 'Inconnu';
  if (platform === 'darwin') cpuModel = sh('sysctl -n machdep.cpu.brand_string') || cpuModel;
  else if (platform === 'linux') cpuModel = sh("grep -m1 'model name' /proc/cpuinfo | cut -d: -f2- | sed 's/^ *//'") || cpuModel;
  else if (platform === 'win32') cpuModel = sh('powershell -NoProfile -Command "(Get-CimInstance Win32_Processor).Name"') || cpuModel;

  const cores = os.cpus().length;
  const ramTotalGB = os.totalmem() / 2 ** 30;
  const ramFreeGB = os.freemem() / 2 ** 30;
  let diskFreeGB = null;
  try {
    const s = fs.statfsSync(os.homedir());
    diskFreeGB = (s.bavail * s.bsize) / 2 ** 30;
  } catch { /* statfs indisponible */ }

  const benchMs = await cpuBenchMs();
  const virtualization = detectVirtualization(platform, arch);

  return {
    platform,
    arch,
    cpuModel,
    cores,
    ramTotalGB: +ramTotalGB.toFixed(1),
    ramFreeGB: +ramFreeGB.toFixed(1),
    diskFreeGB: diskFreeGB === null ? null : +diskFreeGB.toFixed(1),
    benchMs,
    virtualization,
    osRelease: os.release(),
    hostname: os.hostname(),
    at: new Date().toISOString(),
  };
}

module.exports = { runBenchmark, kvmAccessible };
