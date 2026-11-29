'use strict';
// Mode CLI (test sans interface graphique) : node src/main/cli.js --benchmark
const { runBenchmark } = require('./benchmark');
const { recommend, verdict } = require('./recommend');

async function main() {
  const args = process.argv.slice(2);
  if (args.includes('--benchmark') || args.includes('--recommend')) {
    const bench = await runBenchmark();
    const recs = recommend(bench);
    const v = verdict(bench, recs);
    console.log(JSON.stringify({ benchmark: bench, verdict: v, recommandations: recs }, null, 2));
    return;
  }
  if (args.includes('--check-update')) {
    const https = require('https');
    const get = (url) => new Promise((res, rej) => https.get(url, { headers: { 'User-Agent': 'DroidWeb-Updater' } }, (r) => {
      let d = ''; r.on('data', (c) => (d += c)); r.on('end', () => res(JSON.parse(d)));
    }).on('error', rej));
    const rel = await get('https://api.github.com/repos/happybug01/DroidWeb/releases/latest');
    const pkg = require('../../package.json');
    const up = require('./updater');
    const asset = up.pickAsset(rel.assets || [], process.platform, process.arch, rel.tag_name);
    console.log(JSON.stringify({
      current: pkg.version,
      latest: rel.tag_name,
      updateAvailable: up.semverGt(rel.tag_name, pkg.version),
      assetChoisi: asset ? asset.name : null,
      assets: (rel.assets || []).map((a) => a.name),
    }, null, 2));
    return;
  }
  console.log('Usage : node src/main/cli.js --benchmark | --check-update');
}

main().catch((e) => { console.error(e); process.exit(1); });
