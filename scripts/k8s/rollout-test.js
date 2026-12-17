// Usage: node scripts/k8s/rollout-test.js <name> <duration-s> <upgrade-at-s> -- <helm upgrade args...>
// Runs the Phase 5 k6 load against kind and runs `helm upgrade` while it is running.
// Set ROLLBACK=1 to follow a failed upgrade with `helm rollback` and time it.
const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const [name, durationS, upgradeAtS] = process.argv.slice(2, 5);
const helmArgs = process.argv.slice(process.argv.indexOf('--') + 1);
const root = path.join(__dirname, '../..');
const out = path.join(root, 'docs/benchmarks');
const summaryFile = path.join(out, `phase-6-${name}-k6.json`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sh = (cmd, args, opts = {}) => spawnSync(cmd, args, { cwd: root, encoding: 'utf8', ...opts });
const psql = (q) =>
  sh('docker', ['compose', '-f', 'docker-compose.services.yml', 'exec', '-T', 'postgres-services', 'psql', '-U', 'openrole', '-d', 'applications_db', '-Atc', q]).stdout.trim();
const revision = () => Number(JSON.parse(sh('helm', ['history', 'openrole', '-o', 'json', '--max', '1']).stdout)[0].revision);
const images = () => sh('kubectl', ['get', 'deploy', '-o', 'jsonpath={range .items[*]}{.metadata.name}={.spec.template.spec.containers[0].image} {end}']).stdout.trim();

(async () => {
  const start = new Date().toISOString();
  const before = { revision: revision(), images: images() };
  const k6 = spawn('k6', ['run', '-e', 'MULT=1', '-e', `DURATION=${durationS}s`, '-e', 'HOST=localhost', `--summary-export=${summaryFile}`, 'scripts/phase5/load.k6.js'], { cwd: root, stdio: 'ignore' });
  const k6Done = new Promise((r) => k6.on('exit', r));
  await sleep(Number(upgradeAtS) * 1000);

  const result = { name, start, helmArgs, before, load: { durationS: Number(durationS), multiplier: 1 } };
  const t0 = Date.now();
  const up = sh('helm', ['upgrade', 'openrole', 'deploy/helm/openrole', '--wait', '--timeout', process.env.UPGRADE_TIMEOUT || '180s', ...helmArgs]);
  result.upgrade = { seconds: (Date.now() - t0) / 1000, ok: up.status === 0, output: (up.stderr + up.stdout).trim().split('\n').slice(-3).join(' | ') };
  result.afterUpgrade = { revision: revision(), images: images() };

  if (process.env.ROLLBACK === '1') {
    const goodRev = before.revision;
    const t1 = Date.now();
    const rb = sh('helm', ['rollback', 'openrole', String(goodRev), '--wait', '--timeout', '180s']);
    result.rollback = { toRevision: goodRev, seconds: (Date.now() - t1) / 1000, ok: rb.status === 0 };
    result.afterRollback = { revision: revision(), images: images() };
  }

  await k6Done;
  const open = () => psql(`SELECT count(*) FROM applications WHERE created_at >= '${start}' AND status IN ('pending','scored')`);
  for (let i = 0; i < 60 && open() !== '0'; i++) await sleep(2000);
  const rows = psql(`SELECT status || ':' || count(*) FROM applications WHERE created_at >= '${start}' GROUP BY status`).split('\n');
  result.applications = Object.fromEntries(rows.filter(Boolean).map((r) => r.split(':')).map(([k, v]) => [k, Number(v)]));
  const k = JSON.parse(fs.readFileSync(summaryFile, 'utf8')).metrics;
  result.k6 = {
    requests: k.http_reqs.count,
    failed: k.http_req_failed.passes,
    failedRate: k.http_req_failed.value,
    checksFailed: k.checks.fails,
    p95Ms: k.http_req_duration['p(95)'],
    maxMs: k.http_req_duration.max,
  };
  fs.writeFileSync(path.join(out, `phase-6-${name}.json`), JSON.stringify(result, null, 2) + '\n');
  console.log(JSON.stringify(result, null, 2));
})();
