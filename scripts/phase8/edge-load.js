// Usage: node scripts/phase8/edge-load.js <baseUrl> <idsFile> <seconds> <concurrency> [zipfS]
// Requests job pages with a Zipf-shaped popularity so a few listings take most of the traffic.
const fs = require('fs');
const [base, idsFile, seconds = '20', conc = '20', zipfS = '1.1'] = process.argv.slice(2);
const ids = fs.readFileSync(idsFile, 'utf8').split('\n').filter(Boolean);
const s = Number(zipfS);
const weights = ids.map((_, i) => 1 / Math.pow(i + 1, s));
const total = weights.reduce((a, b) => a + b, 0);
const cdf = [];
weights.reduce((acc, w, i) => (cdf[i] = acc + w / total), 0);

function pick() {
  const r = Math.random();
  let lo = 0, hi = cdf.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (cdf[mid] < r) lo = mid + 1; else hi = mid;
  }
  return ids[lo];
}

const lat = [];
const cache = {};
const statuses = {};
let errors = 0;
const end = Date.now() + Number(seconds) * 1000;

async function worker() {
  while (Date.now() < end) {
    const t = performance.now();
    try {
      const res = await fetch(`${base}/jobs/${pick()}`);
      await res.arrayBuffer();
      lat.push(performance.now() - t);
      statuses[res.status] = (statuses[res.status] ?? 0) + 1;
      const c = res.headers.get('x-cache') ?? 'none';
      cache[c] = (cache[c] ?? 0) + 1;
    } catch {
      errors++;
    }
  }
}

(async () => {
  const start = Date.now();
  await Promise.all(Array.from({ length: Number(conc) }, worker));
  const secs = (Date.now() - start) / 1000;
  lat.sort((a, b) => a - b);
  const q = (p) => +lat[Math.min(lat.length - 1, Math.floor(lat.length * p))].toFixed(2);
  const hits = cache.HIT ?? 0;
  console.log(JSON.stringify({
    base, seconds: +secs.toFixed(1), concurrency: Number(conc), distinctIds: ids.length, zipfS: s,
    requests: lat.length, rps: +(lat.length / secs).toFixed(1), errors, statuses, cache,
    hitRatio: +(hits / lat.length).toFixed(4),
    latencyMs: { p50: q(0.5), p95: q(0.95), p99: q(0.99), max: +lat[lat.length - 1].toFixed(2) },
  }, null, 2));
})();
