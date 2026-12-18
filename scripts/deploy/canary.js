// Canary release of one workload, then promote or abort.
// Usage: node scripts/deploy/canary.js <workload> <new-tag> [--window 30] [--rps 20] [--path /search?q=backend] [--port 4102] [--out file.json] [--set KEY=VALUE ...]
// --set entries become env overrides on the canary pod only (used to simulate a bad build).
// Promote = `helm upgrade --set image.tag=<new-tag>` for the whole release; abort = remove the canary, stable untouched.
const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const http = require('http');
const path = require('path');

const argv = process.argv.slice(2);
const [workload, tag] = argv;
const opt = (name, dflt) => { const i = argv.indexOf(`--${name}`); return i === -1 ? dflt : argv[i + 1]; };
const sets = argv.reduce((a, v, i) => (argv[i - 1] === '--set' ? [...a, v] : a), []);
const windowS = Number(opt('window', 30));
const rps = Number(opt('rps', 20));
const urlPath = opt('path', '/search?q=backend');
const port = Number(opt('port', 4102));
const outFile = opt('out', null);
const release = process.env.RELEASE || 'openrole';
const chart = path.join(__dirname, '../../deploy/helm/openrole');
const READY_DEADLINE_S = 60;
const MIN_REQUESTS = 50;
const MAX_ERROR_RATE = 0.01;

const sh = (cmd, args) => spawnSync(cmd, args, { encoding: 'utf8' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const secs = (t0) => Math.round((Date.now() - t0)) / 1000;
const clearEnv = sets.flatMap((s) => ['--set-string', `canary.env.${s.split('=')[0]}=`]);
const helm = (...a) => sh('helm', ['upgrade', release, chart, '--reuse-values', ...a]);

function hit(target) {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port: target, path: urlPath, timeout: 2000, agent: false }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
    req.on('timeout', () => { req.destroy(); resolve(0); });
    req.on('error', () => resolve(0));
  });
}

async function drive(targets, seconds) {
  const stats = Object.fromEntries(Object.keys(targets).map((k) => [k, { requests: 0, errors: 0 }]));
  const end = Date.now() + seconds * 1000;
  const pending = [];
  while (Date.now() < end) {
    for (const [name, p] of Object.entries(targets)) {
      pending.push(hit(p).then((code) => { stats[name].requests++; if (code < 200 || code >= 500) stats[name].errors++; }));
    }
    await sleep(1000 / rps);
  }
  await Promise.all(pending);
  for (const s of Object.values(stats)) s.errorRate = s.requests ? s.errors / s.requests : null;
  return stats;
}

(async () => {
  const result = { workload, candidateTag: tag, canaryEnvOverrides: sets.map((s) => s.split('=')[0]), windowS, rps, start: new Date().toISOString() };
  const stableBefore = sh('kubectl', ['get', 'deploy', workload, '-o', 'jsonpath={.spec.template.spec.containers[0].image}']).stdout;
  result.stableImageBefore = stableBefore;

  const t0 = Date.now();
  const canaryArgs = ['--set', 'canary.enabled=true', '--set', `canary.tag=${tag}`, '--set', `canary.workloads={${workload}}`];
  for (const s of sets) { const i = s.indexOf('='); canaryArgs.push('--set-string', `canary.env.${s.slice(0, i)}=${s.slice(i + 1)}`); }
  const up = helm(...canaryArgs);
  if (up.status !== 0) throw new Error(`helm canary install failed: ${up.stderr}`);
  const rollout = sh('kubectl', ['rollout', 'status', `deploy/${workload}-canary`, `--timeout=${READY_DEADLINE_S}s`]);
  result.canaryReadySeconds = secs(t0);
  result.canaryReady = rollout.status === 0;

  let decision, reason;
  if (!result.canaryReady) {
    decision = 'abort';
    reason = `canary not ready within ${READY_DEADLINE_S}s`;
    result.canaryPodState = sh('kubectl', ['get', 'pods', '-l', `app.kubernetes.io/name=${workload},track=canary`, '--no-headers']).stdout.trim();
  } else {
    const pod = sh('kubectl', ['get', 'pods', '-l', `app.kubernetes.io/name=${workload},track=canary`, '-o', 'jsonpath={.items[0].metadata.name}']).stdout;
    const pf = spawn('kubectl', ['port-forward', `pod/${pod}`, '14999:4102'], { stdio: 'ignore' });
    await sleep(1500);
    const tw = Date.now();
    result.window = await drive({ service: port, canaryPodDirect: 14999 }, windowS);
    result.windowSeconds = secs(tw);
    pf.kill();
    const c = result.window.canaryPodDirect;
    if (c.requests < MIN_REQUESTS) { decision = 'abort'; reason = `only ${c.requests} canary requests, need ${MIN_REQUESTS}`; }
    else if (c.errorRate > MAX_ERROR_RATE) { decision = 'abort'; reason = `canary error rate ${(c.errorRate * 100).toFixed(1)}% over ${(MAX_ERROR_RATE * 100)}%`; }
    else { decision = 'promote'; reason = `canary error rate ${(c.errorRate * 100).toFixed(2)}% over ${c.requests} requests`; }
  }

  const tp = Date.now();
  if (decision === 'promote') {
    const r = helm('--set', 'canary.enabled=false', ...clearEnv, '--set', `image.tag=${tag}`, '--wait', '--timeout', '180s');
    result.promoteSeconds = secs(tp);
    result.promoteOk = r.status === 0;
  } else {
    const r = helm('--set', 'canary.enabled=false', ...clearEnv, '--wait', '--timeout', '60s');
    result.abortCleanupSeconds = secs(tp);
    result.abortOk = r.status === 0;
  }
  result.decision = decision;
  result.reason = reason;
  result.totalSeconds = secs(t0);
  result.stableImageAfter = sh('kubectl', ['get', 'deploy', workload, '-o', 'jsonpath={.spec.template.spec.containers[0].image}']).stdout;
  result.canaryDeploymentGone = sh('kubectl', ['get', 'deploy', `${workload}-canary`]).status !== 0;
  console.log(JSON.stringify(result, null, 2));
  if (outFile) fs.writeFileSync(outFile, JSON.stringify(result, null, 2) + '\n');
  process.exit(decision === 'promote' ? 0 : 3);
})().catch((e) => { console.error(e); process.exit(1); });
