// Usage: node scripts/k8s/hpa-test.js <name> <multiplier> <duration-s> [cooldown-s]
// Runs the Phase 5 k6 load against kind and samples every HPA every 5 s.
const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const [name, mult, durationS, cooldownS = '90'] = process.argv.slice(2);
const root = path.join(__dirname, '../..');
const out = path.join(root, 'docs/benchmarks');
const summaryFile = path.join(out, `phase-6-${name}-k6.json`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const hpas = () => JSON.parse(spawnSync('kubectl', ['get', 'hpa', '-o', 'json'], { encoding: 'utf8' }).stdout).items.map((h) => ({
  name: h.metadata.name,
  current: h.status.currentReplicas,
  desired: h.status.desiredReplicas,
  cpuPct: h.status.currentMetrics?.[0]?.resource?.current?.averageUtilization ?? null,
}));

(async () => {
  const samples = [];
  const t0 = Date.now();
  const k6 = spawn('k6', ['run', '-e', `MULT=${mult}`, '-e', `DURATION=${durationS}s`, '-e', 'HOST=localhost', `--summary-export=${summaryFile}`, 'scripts/phase5/load.k6.js'], { cwd: root, stdio: 'ignore' });
  let done = false;
  k6.on('exit', () => (done = true));
  const sample = () => samples.push({ t: Math.round((Date.now() - t0) / 1000), hpa: hpas() });
  sample();
  while (!done) {
    await sleep(5000);
    sample();
  }
  const loadEnded = Math.round((Date.now() - t0) / 1000);
  for (let i = 0; i < Number(cooldownS) / 5; i++) {
    await sleep(5000);
    sample();
  }
  const names = samples[0].hpa.map((h) => h.name);
  const summary = {};
  for (const n of names) {
    const series = samples.map((s) => ({ t: s.t, ...s.hpa.find((h) => h.name === n) }));
    const start = series[0].current;
    const peak = Math.max(...series.map((x) => x.current));
    const firstOut = series.find((x) => x.current > start);
    const last = series[series.length - 1];
    summary[n] = {
      startReplicas: start,
      peakReplicas: peak,
      finalReplicas: last.current,
      secondsToFirstScaleOut: firstOut ? firstOut.t : null,
      peakCpuPct: Math.max(...series.map((x) => x.cpuPct ?? 0)),
    };
  }
  const k = JSON.parse(fs.readFileSync(summaryFile, 'utf8')).metrics;
  const result = {
    name, multiplier: Number(mult), loadSeconds: Number(durationS), loadEndedAtSecond: loadEnded, cooldownSeconds: Number(cooldownS),
    k6: { requests: k.http_reqs.count, failed: k.http_req_failed.passes, failedRate: k.http_req_failed.value, checksFailed: k.checks.fails, p95Ms: k.http_req_duration['p(95)'], maxMs: k.http_req_duration.max },
    summary, samples,
  };
  fs.writeFileSync(path.join(out, `phase-6-${name}.json`), JSON.stringify(result, null, 1) + '\n');
  console.log(JSON.stringify({ ...result, samples: undefined }, null, 2));
})();
