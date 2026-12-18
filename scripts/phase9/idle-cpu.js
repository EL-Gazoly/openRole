// Usage: node scripts/phase9/idle-cpu.js <service> [seconds] [baseline,poll-off,fixed,fixed-full,fixed-poll-off]
// Runs one service on its own with different settings and reports CPU used while it receives no traffic.
const { spawn, execSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '../..');
const service = process.argv[2] || 'listings';
const seconds = Number(process.argv[3] || 60);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const cpu = (pid) => {
  const [m, s] = execSync(`ps -o cputime= -p ${pid}`).toString().trim().split(':');
  return Number(m) * 60 + Number(s);
};

const VARIANTS = {
  baseline: { name: 'observability off, kafkajs as shipped, relay poll 100 ms', env: { OBSERVABILITY: 'off', KAFKAJS_IDLE_FIX: '0' } },
  'poll-off': { name: 'observability off, kafkajs as shipped, relay poll 60000 ms', env: { OBSERVABILITY: 'off', KAFKAJS_IDLE_FIX: '0', OUTBOX_POLL_MS: '60000' } },
  fixed: { name: 'observability off, idle timer fix, relay poll 100 ms', env: { OBSERVABILITY: 'off' } },
  'fixed-full': { name: 'full observability, idle timer fix, relay poll 100 ms', env: { OBSERVABILITY: 'full' } },
  'fixed-poll-off': { name: 'observability off, idle timer fix, relay poll 60000 ms', env: { OBSERVABILITY: 'off', OUTBOX_POLL_MS: '60000' } },
};
const variants = (process.argv[4] || 'baseline,fixed,fixed-full').split(',').map((k) => VARIANTS[k]);

(async () => {
  const out = [];
  for (const v of variants) {
    const child = spawn('node', ['-r', './dist/shared/tracing.js', `dist/${service}/main.js`], {
      cwd: path.join(root, 'services'),
      env: { ...process.env, OTEL_SERVICE_NAME: service, ...v.env },
      stdio: 'ignore',
    });
    await sleep(20000);
    const c0 = cpu(child.pid);
    await sleep(seconds * 1000);
    const c1 = cpu(child.pid);
    child.kill('SIGKILL');
    const r = { variant: v.name, service, seconds, millicores: Number((((c1 - c0) / seconds) * 1000).toFixed(1)) };
    console.log(JSON.stringify(r));
    out.push(r);
    await sleep(2000);
  }
  fs.writeFileSync(path.join(root, `docs/benchmarks/phase-9-idle-cpu-${service}-fix.json`), JSON.stringify(out, null, 1) + '\n');
  process.exit(0);
})();
