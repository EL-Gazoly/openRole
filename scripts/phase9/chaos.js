// Chaos experiments for Phase 9. Usage: node scripts/phase9/chaos.js poison|steady|kill-matching|kill-broker [rate] [seconds]
// Needs the Phase 5 stack, the observability stack, the services (ENABLE_FAULTS=1) and scripts/phase9/webhook-sink.js writing to $WEBHOOK_LOG.
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');
const L = require('../phase5/lib');

const root = path.join(__dirname, '../..');
const PROM = 'http://localhost:9090';
const WEBHOOK_LOG = process.env.WEBHOOK_LOG || '/tmp/p9-webhook.jsonl';
const sh = (cmd) => execSync(cmd, { cwd: root, stdio: 'pipe' }).toString();

async function prom(expr) {
  const r = await fetch(`${PROM}/api/v1/query?query=${encodeURIComponent(expr)}`);
  const j = await r.json();
  return j.data.result;
}
const scalar = async (expr) => {
  const r = await prom(expr);
  return r.length ? Number(r[0].value[1]) : null;
};

function startSampler(t0, interval = 1000) {
  const samples = [];
  const firstSeen = {};
  let running = true;
  const loop = (async () => {
    while (running) {
      const started = Date.now();
      try {
        const [alerts, lag, dlq, urp, brokers, down, comp] = await Promise.all([
          prom('ALERTS{alertstate=~"pending|firing"}'),
          scalar('max(kafka_consumergroup_lag)'),
          scalar('sum(kafka_dlq_messages)'),
          scalar('kafka_under_replicated_partitions'),
          scalar('kafka_brokers'),
          scalar('count(up == 0)'),
          scalar('sum(saga_compensations_total)'),
        ]);
        const now = Date.now();
        const list = alerts.map((a) => ({ name: a.metric.alertname, state: a.metric.alertstate, key: [a.metric.group, a.metric.service, a.metric.job, a.metric.topic].filter(Boolean).join('/') }));
        for (const a of list) firstSeen[`${a.name}|${a.key}|${a.state}`] ??= (now - t0) / 1000;
        samples.push({ t: (now - t0) / 1000, alerts: list.map((a) => `${a.name}${a.key ? '[' + a.key + ']' : ''}:${a.state}`), maxLag: lag, dlq, underReplicated: urp, brokers, targetsDown: down, compensations: comp });
      } catch (e) {
        samples.push({ t: (Date.now() - t0) / 1000, error: e.message });
      }
      await L.sleep(Math.max(0, interval - (Date.now() - started)));
    }
  })();
  return { samples, firstSeen, stop: async () => { running = false; await loop; } };
}

function webhookEvents(sinceMs) {
  if (!fs.existsSync(WEBHOOK_LOG)) return [];
  return fs.readFileSync(WEBHOOK_LOG, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((e) => e.received >= sinceMs);
}

async function openLoop(rate, seconds, listings, t0) {
  const stats = { sent: 0, accepted: 0, rejected: {}, errors: 0, ids: [], latencies: [] };
  const inflight = new Set();
  const end = Date.now() + seconds * 1000;
  let n = 0;
  while (Date.now() < end) {
    const due = t0 + (n * 1000) / rate;
    n++;
    const wait = due - Date.now();
    if (wait > 0) await L.sleep(wait);
    stats.sent++;
    const p = (async () => {
      const started = Date.now();
      try {
        const applicant = L.randomUUID();
        const resume = await L.uploadResume(applicant);
        const r = await L.apply(listings[Math.floor(Math.random() * listings.length)], applicant, resume);
        stats.latencies.push(Date.now() - started);
        if (r.status === 202) {
          stats.accepted++;
          stats.ids.push(r.body.application_id);
        } else stats.rejected[r.status] = (stats.rejected[r.status] || 0) + 1;
      } catch (e) {
        stats.errors++;
      }
    })().finally(() => inflight.delete(p));
    inflight.add(p);
  }
  await Promise.all(inflight);
  return stats;
}

async function truth(ids) {
  const apps = L.db('applications_db');
  const rows = (await apps.query('SELECT status, count(*)::int AS n FROM applications WHERE id = ANY($1) GROUP BY 1', [ids])).rows;
  const byStatus = Object.fromEntries(rows.map((r) => [r.status, r.n]));
  const scores = await L.db('matching_db').query('SELECT application_id, count(*)::int AS n FROM application_scores WHERE application_id = ANY($1) GROUP BY 1 HAVING count(*) > 1', [ids]);
  const emails = await L.db('notifications_db').query("SELECT dedupe_key FROM emails WHERE dedupe_key = ANY($1) GROUP BY 1 HAVING count(*) > 1", [ids.map((i) => 'employer:' + i)]);
  return { total: ids.length, byStatus, missing: ids.length - rows.reduce((s, r) => s + r.n, 0), duplicateScores: scores.rowCount, duplicateEmails: emails.rowCount };
}

async function drain(ids, maxSec = 90) {
  const apps = L.db('applications_db');
  const t = Date.now();
  for (;;) {
    const r = await apps.query("SELECT count(*)::int AS n FROM applications WHERE id = ANY($1) AND status IN ('pending','scored')", [ids]);
    if (r.rows[0].n === 0) return (Date.now() - t) / 1000;
    if (Date.now() - t > maxSec * 1000) return null;
    await L.sleep(1000);
  }
}

const OUTAGE = Number(process.env.OUTAGE || 30);
const pidOf = (s) => Number(fs.readFileSync(path.join(root, `services/.run/${s}.pid`), 'utf8'));

const experiments = {
  poison: {
    hypothesis: 'A resume with the poison marker reaches ingestion-parser.dlq after three retries (about 7 s), DeadLetterMessages notifies within 30 s of the application being created, the saga compensates the application, and there is no duplicate effect.',
    async run(ctx) {
      const listing = await L.createListing();
      await L.sleep(1500);
      const applicant = L.randomUUID();
      const resume = await L.uploadResume(applicant, 'Engineer. [[poison]]');
      ctx.mark('fault_injected');
      const r = await L.apply(listing, applicant, resume);
      ctx.ids.push(r.body.application_id);
      const done = await L.waitStatus(r.body.application_id, ['submitted', 'failed'], 60000);
      ctx.mark('application_' + done.status);
      await L.sleep(25000);
    },
  },
  steady: {
    hypothesis: 'With no fault, every submitted application has one complete trace across all five services.',
    async run(ctx) {
      const listings = [];
      for (let i = 0; i < 5; i++) listings.push(await L.createListing());
      await L.sleep(1500);
      ctx.t0 = Date.now();
      Object.assign(ctx.load, await openLoop(ctx.rate, ctx.seconds, listings, ctx.t0));
      ctx.ids.push(...ctx.load.ids);
    },
  },
  'kill-matching': {
    hypothesis: 'Killing matching under load: ServiceDown notifies within 30 s, ConsumerLagHigh fires for matching groups, applications in flight are compensated by the 15 s watchdog (none left pending), apply requests keep succeeding, and after the restart the backlog drains with no duplicate score.',
    async run(ctx) {
      const listings = [];
      for (let i = 0; i < 5; i++) listings.push(await L.createListing());
      await L.sleep(1500);
      ctx.t0 = Date.now();
      const load = openLoop(ctx.rate, ctx.seconds, listings, ctx.t0);
      await L.sleep(20000);
      ctx.mark('fault_injected');
      process.kill(pidOf('matching'), 'SIGKILL');
      await L.sleep(OUTAGE * 1000);
      ctx.mark('restarted');
      sh('./scripts/services-run.sh start matching');
      Object.assign(ctx.load, await load);
      ctx.ids.push(...ctx.load.ids);
    },
  },
  'kill-broker': {
    hypothesis: 'Killing one of three Kafka brokers under load: KafkaUnderReplicated notifies within 30 s, no accepted application is lost, and every application ends submitted or failed.',
    async run(ctx) {
      const listings = [];
      for (let i = 0; i < 5; i++) listings.push(await L.createListing());
      await L.sleep(1500);
      ctx.t0 = Date.now();
      const load = openLoop(ctx.rate, ctx.seconds, listings, ctx.t0);
      await L.sleep(20000);
      ctx.mark('fault_injected');
      sh('docker kill openrole-kafka-2-1');
      await L.sleep(OUTAGE * 1000);
      ctx.mark('restarted');
      sh('docker start openrole-kafka-2-1');
      Object.assign(ctx.load, await load);
      ctx.ids.push(...ctx.load.ids);
    },
  },
};

(async () => {
  const name = process.argv[2];
  const exp = experiments[name];
  if (!exp) throw new Error('experiment: ' + Object.keys(experiments).join(', '));
  const rate = Number(process.argv[3] || 20);
  const seconds = Number(process.argv[4] || 100);
  for (let i = 0; i < 300; i++) {
    const active = await prom('ALERTS{alertstate=~"pending|firing"}');
    if (!active.length) break;
    if (i === 0) console.log('waiting for alerts from an earlier run to clear');
    await L.sleep(2000);
  }
  const t0 = Date.now();
  const sampler = startSampler(t0);
  const marks = {};
  const ctx = { t0, rate, seconds, ids: [], load: {}, mark: (k) => (marks[k] = (Date.now() - t0) / 1000) };
  await L.sleep(3000);
  const startedAt = Date.now();
  ctx.t0 = Date.now();
  await exp.run(ctx);
  const t1 = Date.now();
  const drained = await drain(ctx.ids);
  await L.sleep(15000);
  await sampler.stop();
  const result = {
    experiment: name,
    hypothesis: exp.hypothesis,
    startedAt: new Date(t0).toISOString(),
    config: { rate, seconds },
    marks,
    drainSecondsAfterLoad: drained,
    firstSeenSeconds: sampler.firstSeen,
    webhook: webhookEvents(startedAt).map((e) => ({ at: (e.received - t0) / 1000, status: e.status, alert: e.alert, labels: { group: e.labels.group, job: e.labels.job, service: e.labels.service, topic: e.labels.topic } })),
    load: { sent: ctx.load.sent, accepted: ctx.load.accepted, rejected: ctx.load.rejected, errors: ctx.load.errors, p50ms: pct(ctx.load.latencies, 0.5), p95ms: pct(ctx.load.latencies, 0.95) },
    truth: await truth(ctx.ids),
    applicationIds: ctx.ids,
    timeline: sampler.samples,
  };
  fs.writeFileSync(path.join(root, `docs/benchmarks/phase-9-chaos-${name}${process.env.RUN ? '-' + process.env.RUN : ''}.json`), JSON.stringify(result, null, 1) + '\n');
  console.log(JSON.stringify({ marks, firstSeen: result.firstSeenSeconds, webhook: result.webhook, load: result.load, truth: result.truth, drainSecondsAfterLoad: drained }, null, 1));
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });

function pct(a, p) {
  if (!a || !a.length) return null;
  const s = [...a].sort((x, y) => x - y);
  return s[Math.min(s.length - 1, Math.floor(s.length * p))];
}
