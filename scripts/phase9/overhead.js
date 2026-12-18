// Usage: node scripts/phase9/overhead.js [rate] [seconds] [rounds]
// Restarts the services with OBSERVABILITY=off|metrics|full in turn and applies the same open-loop load to each.
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');
const L = require('../phase5/lib');

const root = path.join(__dirname, '../..');
const rate = Number(process.argv[2] || 40);
const seconds = Number(process.argv[3] || 40);
const rounds = Number(process.argv[4] || 2);
const SERVICES = ['listings', 'search', 'applications', 'matching', 'ingestion', 'notifications'];

const pid = (s) => Number(fs.readFileSync(path.join(root, `services/.run/${s}.pid`), 'utf8'));
const cpuSeconds = (p) => {
  const t = execSync(`ps -o cputime= -p ${p}`).toString().trim();
  const [m, s] = t.split(':');
  return Number(m) * 60 + Number(s);
};
const rssMb = (p) => Number(execSync(`ps -o rss= -p ${p}`).toString().trim()) / 1024;
const pct = (a, p) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(s.length * p))]; };

async function waitReady() {
  for (let i = 0; i < 120; i++) {
    try {
      for (const s of SERVICES) await L.http('GET', `${L.URLS[s]}/${s === 'listings' ? 'health' : 'stats'}`);
      return;
    } catch { await L.sleep(500); }
  }
  throw new Error('services not ready');
}

async function settled(maxSec = 180) {
  let last = '';
  let since = Date.now();
  for (let i = 0; i < maxSec; i++) {
    const text = await (await fetch('http://localhost:9308/metrics')).text().catch(() => '');
    const members = text.split('\n').filter((l) => l.startsWith('kafka_consumergroup_members')).join('|');
    const lag = Math.max(0, ...text.split('\n').filter((l) => l.startsWith('kafka_consumergroup_lag')).map((l) => Number(l.split(' ').pop())));
    if (members && members === last && lag < 5) {
      if (Date.now() - since > 15000) return;
    } else {
      last = members;
      since = Date.now();
    }
    await L.sleep(1000);
  }
  throw new Error('consumer groups did not settle');
}

async function load(listings, secs) {
  const lat = [];
  const ids = [];
  let errors = 0;
  const inflight = new Set();
  const t0 = Date.now();
  const end = t0 + secs * 1000;
  for (let n = 0; Date.now() < end; n++) {
    const wait = t0 + (n * 1000) / rate - Date.now();
    if (wait > 0) await L.sleep(wait);
    const p = (async () => {
      const started = Date.now();
      try {
        const a = L.randomUUID();
        const r = await L.uploadResume(a);
        const ap = await L.apply(listings[n % listings.length], a, r);
        lat.push(Date.now() - started);
        if (ap.status === 202) ids.push(ap.body.application_id); else errors++;
      } catch { errors++; }
    })().finally(() => inflight.delete(p));
    inflight.add(p);
  }
  await Promise.all(inflight);
  return { lat, ids, errors };
}

async function round(mode) {
  execSync(`OBSERVABILITY=${mode} ./scripts/services-run.sh restart`, { cwd: root, stdio: 'pipe' });
  await L.sleep(8000);
  await waitReady();
  await settled();
  const listings = [];
  for (let i = 0; i < 5; i++) listings.push(await L.createListing());
  await L.sleep(2000);
  await load(listings, 10);
  await L.sleep(5000);
  const cpu0 = SERVICES.map((s) => cpuSeconds(pid(s)));
  const t = Date.now();
  const r = await load(listings, seconds);
  const wall = (Date.now() - t) / 1000;
  await L.sleep(8000);
  const cpu1 = SERVICES.map((s) => cpuSeconds(pid(s)));
  const rss = SERVICES.reduce((sum, s) => sum + rssMb(pid(s)), 0);
  const e2e = (await L.db('applications_db').query(
    `SELECT extract(epoch FROM (l.at - a.created_at))::float AS s FROM applications a JOIN saga_log l ON l.application_id = a.id AND l.step = 'completed' WHERE a.id = ANY($1)`, [r.ids])).rows.map((x) => x.s);
  const cpuTotal = cpu1.reduce((s, v, i) => s + v - cpu0[i], 0);
  return {
    mode, rate, seconds, hostLoadAvg: require('os').loadavg()[0].toFixed(1), accepted: r.ids.length, errors: r.errors, completed: e2e.length,
    applyP50ms: pct(r.lat, 0.5), applyP95ms: pct(r.lat, 0.95), applyP99ms: pct(r.lat, 0.99),
    sagaP50s: pct(e2e, 0.5) === null ? null : Number(pct(e2e, 0.5).toFixed(3)), sagaP95s: pct(e2e, 0.95) === null ? null : Number(pct(e2e, 0.95).toFixed(3)),
    cpuSecondsPerApplication: Number((cpuTotal / r.ids.length).toFixed(4)), cpuSecondsTotal: Number(cpuTotal.toFixed(1)), wallSeconds: wall,
    cpuByService: Object.fromEntries(SERVICES.map((s, i) => [s, Number((cpu1[i] - cpu0[i]).toFixed(1))])),
    rssMbTotal: Number(rss.toFixed(0)),
  };
}

(async () => {
  const results = [];
  for (let i = 0; i < rounds; i++)
    for (const mode of ['off', 'metrics', 'full']) {
      const r = await round(mode);
      console.log(JSON.stringify(r));
      results.push(r);
    }
  fs.writeFileSync(path.join(root, 'docs/benchmarks/phase-9-overhead.json'), JSON.stringify(results, null, 1) + '\n');
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
