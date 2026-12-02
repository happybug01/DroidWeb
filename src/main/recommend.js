'use strict';
// Moteur de recommandation : quelle version d'Android virtualiser selon la machine ?
// Statuts : recommande | possible | deconseille | indisponible
// Plage supportée par DroidWeb : Android 11 (API 30) jusqu'au dernier Android connu.
// Android 9 (API 28) ET Android 10 (API 29) sont indisponibles : testé sur cette machine,
// l'encodeur H.264 de leurs images émulateur échoue (API 28 : MediaCodec 0x80000000 ;
// API 29 : screenrecord 'Encoder failed err=-38', boucle 'Codec error' côté scrcpy)
// → aucune image produite, écran blanc. Android 11+ : encodeur OK, vidéo ws-scrcpy OK (vérifié API 30→34).
// À chaque nouvelle version d'Android, ajouter une ligne ici (et le repli de canal
// dans installer.js fera le reste).
const VERSIONS = [
  // Volontairement listés mais INDISPONIBLES (encodeur H.264 cassé sur cette machine).
  { api: 28, name: 'Android 9 Pie', minRAM: 6, recRAM: 8, unsupported: 'Indisponible : l\'encodeur vidéo H.264 de l\'émulateur Android 9 (API 28) échoue (MediaCodec error 0x80000000) → aucune image, écran blanc. Utilisez Android 11+.' },
  { api: 29, name: 'Android 10', minRAM: 6, recRAM: 8, unsupported: 'Indisponible sur cette machine : l\'encodeur H.264 de l\'émulateur Android 10 (API 29) échoue (screenrecord : Encoder failed err=-38) → aucune image, écran blanc. Utilisez Android 11+.' },
  { api: 30, name: 'Android 11', minRAM: 8, recRAM: 10, tag: 'Le plus ancien supporté' },
  { api: 30, name: 'Android 11', minRAM: 8, recRAM: 10 },
  { api: 31, name: 'Android 12', minRAM: 8, recRAM: 12 },
  { api: 32, name: 'Android 12L', minRAM: 8, recRAM: 12 },
  { api: 33, name: 'Android 13', minRAM: 10, recRAM: 12 },
  { api: 34, name: 'Android 14', minRAM: 10, recRAM: 12 },
  { api: 35, name: 'Android 15', minRAM: 12, recRAM: 16 },
  { api: 36, name: 'Android 16', minRAM: 12, recRAM: 16, tag: 'Le plus récent' },
];

// Images ARM64 (arm64-v8a) disponibles depuis l'API 21 (vérifié via sdkmanager --list).
// Sur un Mac Apple Silicon (arm64), seules les images arm64 peuvent tourner nativement.
const ARM64_MIN_API = 21;
// Version minimale supportée : Android 11 (API 30). Android 9/10 retirés car
// l'encodeur H.264 de leurs images émulateur échoue sur cette machine → écran blanc.
const MIN_API = 30;

const fmt = (n) => (n === null || n === undefined ? '?' : String(Math.round(n * 10) / 10).replace('.', ','));

function recommend(bench) {
  const arm64Only = bench.platform === 'darwin' && bench.arch === 'arm64';
  const disk = bench.diskFreeGB;
  return VERSIONS.map((v) => {
    const reasons = [];
    let status;
    if (v.unsupported) {
      status = 'indisponible';
      reasons.push(v.unsupported);
    } else if (arm64Only && v.api < ARM64_MIN_API) {
      status = 'indisponible';
      reasons.push('Image x86_64 uniquement : incompatible avec un Mac Apple Silicon (ARM64)');
    } else if (!bench.virtualization.available) {
      status = 'deconseille';
      reasons.push('Virtualisation matérielle non détectée : l\'émulateur sera très lent ou refusera de démarrer');
    } else if (bench.ramTotalGB >= v.recRAM && (disk === null || disk >= 12)) {
      status = 'recommande';
      reasons.push(`${v.recRAM} Go de RAM recommandés — vous avez ${fmt(bench.ramTotalGB)} Go`);
    } else if (bench.ramTotalGB >= v.minRAM && (disk === null || disk >= 10)) {
      status = 'possible';
      reasons.push(`Minimum ${v.minRAM} Go de RAM — fonctionnel mais peut manquer de fluidité (vous avez ${fmt(bench.ramTotalGB)} Go)`);
    } else {
      status = 'deconseille';
      reasons.push(`Trop gourmand : ${v.minRAM} Go de RAM minimum requis, vous avez ${fmt(bench.ramTotalGB)} Go`);
    }
    if (disk !== null && disk < 10) {
      if (status === 'recommande') status = 'possible';
      reasons.push(`Espace disque faible : ${fmt(disk)} Go libres, ~10 Go nécessaires pour l'image Android`);
    }
    if (v.tag) reasons.push(v.tag);
    return {
      ...v,
      status,
      reasons,
      imageArch: arm64Only ? 'arm64-v8a' : 'x86_64',
      pkg: `system-images;android-${v.api};${'{TYPE}'};${arm64Only ? 'arm64-v8a' : 'x86_64'}`,
    };
  }).sort((a, b) => b.api - a.api);
}

// Verdict global lisible par un humain.
function verdict(bench, recs) {
  const top = recs.find((r) => r.status === 'recommande');
  if (!bench.virtualization.available) {
    return { niveau: 'bloquee', texte: 'Virtualisation matérielle absente : activez VT-x/AMD-V (ou KVM) d\'abord, sinon aucune version ne pourra tourner correctement.' };
  }
  if (top) return { niveau: 'capable', texte: `Machine capable : ${top.name} est recommandé. Les versions plus récentes sont aussi envisageables.` };
  const possible = recs.find((r) => r.status === 'possible');
  if (possible) return { niveau: 'modeste', texte: `Machine modeste : ${possible.name} est le meilleur compromis. Au-delà, ce sera lent.` };
  return { niveau: 'insuffisante', texte: 'Ressources insuffisantes pour une expérience fluide : privilégiez Android 10 ou une machine plus puissante.' };
}

module.exports = { VERSIONS, ARM64_MIN_API, MIN_API, recommend, verdict };
