// Usage: node scripts/phase9/overhead-micro.js [seconds per cell] [rounds]
// Cost of the instrumentation on the request path alone: one server built from the shared HTTP and DB code, driven closed-loop
// with 32 connections, in three modes (off, metrics, full), interleaved. /ping does no I/O; /db does one SELECT 1.
// Tracing exports to a local black hole so the span processor and serialisation are included but no backend is.
const http = require('http');
const fs = require('fs');
const path = require('path');
const { spawn, execSync } = require('child_process');

const root = path.join(__dirname, '../..');
const secs = Number(process.argv[2] || 12);
const rounds = Number(process.argv[3] || 3);
const PORT = 4390;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const cpu = (pid) => {
  const [m, s] = execSync(`ps -o cputime= -p ${pid}`).toString().trim().split(':');
  return Number(m) * 60 + Number(s);
};
const pct = (a, p) => { const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(s.length * p))]; };

let spansBytes = 0;
const sink = http.createServer((req, res) => {
  req.on('data', (c) => (spansBytes += c.length));
  req.on('end', () => res.writeHead(200, { 'content-type': 'application/json' }).end('{}'));
}).listen(4319);

async function drive(route, seconds) {
  const agent = new http.Agent({ keepAlive: true, maxSockets: 32 });
  const lat = [];
  let errors = 0;
  const end = Date.now() + seconds * 1000;
  const one = () => new Promise((resolve) => {
    const t = process.hrtime.bigint();
    http.get({ host: '127.0.0.1', port: PORT, path: route, agent }, (res) => {
      res.resume();
      res.on('end', () => { lat.push(Number(process.hrtime.bigint() - t) / 1e6); if (res.statusCode !== 200) errors++; resolve(); });
    }).on('error', () => { errors++; resolve(); });
  });
  await Promise.all(Array.from({ length: 32 }, async () => { while (Date.now() < end) await one(); }));
  agent.destroy();
  return { lat, errors };
}

async function cell(mode) {
  const child = spawn('node', ['-r', './dist/shared/tracing.js', path.join(root, 'scripts/phase9/overhead-server.js')], {
    cwd: path.join(root, 'services'),
    env: { ...process.env, PORT: String(PORT), OBSERVABILITY: mode, OTEL_SERVICE_NAME: 'overhead', OTEL_EXPORTER_OTLP_ENDPOINT: 'http://localhost:4319/v1/traces' },
    stdio: 'ignore',
  });
  await sleep(2500);
  const out = [];
  for (const route of ['/ping', '/db']) {
    await drive(route, 2);
    const c0 = cpu(child.pid);
    const b0 = spansBytes;
    const t0 = Date.now();
    const { lat, errors } = await drive(route, secs);
    const wall = (Date.now() - t0) / 1000;
    await sleep(1500);
    const c1 = cpu(child.pid);
    out.push({
      mode, route, requests: lat.length, errors, reqPerSec: Math.round(lat.length / wall),
      p50ms: Number(pct(lat, 0.5).toFixed(2)), p95ms: Number(pct(lat, 0.95).toFixed(2)),
      serverCpuMsPerRequest: Number((((c1 - c0) * 1000) / lat.length).toFixed(3)), exportedKB: Math.round((spansBytes - b0) / 1024),
    });
  }
  child.kill('SIGKILL');
  await sleep(500);
  return out;
}

(async () => {
  const all = [];
  for (let r = 0; r < rounds; r++)
    for (const mode of ['off', 'metrics', 'full']) {
      for (const row of await cell(mode)) {
        row.round = r + 1;
        row.hostLoadAvg = Number(require('os').loadavg()[0].toFixed(1));
        console.log(JSON.stringify(row));
        all.push(row);
      }
    }
  fs.writeFileSync(path.join(root, 'docs/benchmarks/phase-9-overhead-micro.json'), JSON.stringify(all, null, 1) + '\n');
  process.exit(0);
})();
