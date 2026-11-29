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
  console.log('Usage : node src/main/cli.js --benchmark');
}

main().catch((e) => { console.error(e); process.exit(1); });
