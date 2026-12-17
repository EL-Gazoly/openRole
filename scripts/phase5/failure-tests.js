// Failure tests for Phase 5. Usage: node scripts/phase5/failure-tests.js kill|poison|duplicate|storm|durability
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');
const { Kafka, logLevel } = require('../../services/node_modules/kafkajs');
const L = require('./lib');

const root = path.join(__dirname, '../..');
const kafka = new Kafka({ clientId: 'failure-tests', brokers: ['localhost:19092', 'localhost:19093', 'localhost:19094'], logLevel: logLevel.NOTHING });
const out = (name, data) => {
  fs.writeFileSync(path.join(root, `docs/benchmarks/phase-5-${name}.json`), JSON.stringify(data, null, 2) + '\n');
  console.log(JSON.stringify(data, null, 2));
};
const svc = (cmd, name, env = '') => execSync(`${env} ${root}/scripts/services-run.sh ${cmd} ${name}`, { stdio: 'inherit' });

async function topicCount(topic) {
  const admin = kafka.admin();
  await admin.connect();
  const offs = await admin.fetchTopicOffsets(topic);
  await admin.disconnect();
  return offs.reduce((s, o) => s + (Number(o.high) - Number(o.low)), 0);
}

async function readAll(topic, waitMs = 4000) {
  const c = kafka.consumer({ groupId: 'ft-' + L.randomUUID() });
  await c.connect();
  await c.subscribe({ topic, fromBeginning: true });
  const msgs = [];
  await c.run({ eachMessage: async ({ message }) => msgs.push(message) });
  await L.sleep(waitMs);
  await c.disconnect();
  return msgs;
}

async function waitUp(s, tries = 120) {
  for (let i = 0; ; i++) {
    try {
      await L.http('GET', `${L.URLS[s]}/stats`);
      return;
    } catch (e) {
      if (i > tries) throw e;
      await L.sleep(500);
    }
  }
}

async function ensureHealthy() {
  for (const s of ['ingestion', 'applications', 'matching', 'notifications']) await waitUp(s);
}

async function seedApps(n, content, email = 'a@seeker.test', listingOverrides = {}) {
  const listing = await L.createListing(listingOverrides);
  await L.sleep(1500);
  const apps = [];
  for (let i = 0; i < n; i++) {
    const applicant = L.randomUUID();
    const resume = await L.uploadResume(applicant, content);
    const r = await L.apply(listing, applicant, resume, L.randomUUID(), email);
    if (r.status !== 202) throw new Error('apply failed ' + JSON.stringify(r));
    apps.push({ id: r.body.application_id, applicant, resume });
  }
  return { listing, apps };
}

async function counts(appIds) {
  const ing = L.db('ingestion_db');
  const parsedEvents = await ing.query("SELECT payload->>'application_id' AS a, count(*)::int AS n FROM outbox WHERE type='resume.parsed' AND payload->>'application_id' = ANY($1) GROUP BY 1", [appIds]);
  const emails = await L.db('notifications_db').query("SELECT dedupe_key, count(*)::int AS n FROM emails WHERE dedupe_key = ANY($1) GROUP BY 1", [appIds.map((a) => 'employer:' + a)]);
  const scores = await L.db('matching_db').query('SELECT application_id, count(*)::int AS n FROM application_scores WHERE application_id = ANY($1) GROUP BY 1', [appIds]);
  const over = (rows) => rows.filter((r) => r.n > 1).length;
  return { parsedEventRows: parsedEvents.rows.length, parsedEventDuplicates: over(parsedEvents.rows), emailRows: emails.rows.length, emailDuplicates: over(emails.rows), scoreRows: scores.rows.length, scoreDuplicates: over(scores.rows) };
}

const tests = {
  async kill() {
    svc('restart', 'ingestion', 'ENABLE_FAULTS=1 POST_COMMIT_SLEEP_MS=4000');
    await waitUp('ingestion');
    await L.sleep(3000);
    const dlqBefore = await topicCount('ingestion-parser.dlq');
    const { apps } = await seedApps(6, 'Engineer with Kafka and Postgres experience.');
    await L.sleep(2500);
    const pid = fs.readFileSync(path.join(root, 'services/.run/ingestion.pid'), 'utf8').trim();
    execSync(`kill -9 ${pid}`);
    const killedAt = Date.now();
    console.log('ingestion killed with SIGKILL mid-message');
    svc('start', 'ingestion', 'ENABLE_FAULTS=1');
    await waitUp('ingestion');
    const ids = apps.map((a) => a.id);
    const states = [];
    for (const a of apps) states.push((await L.waitStatus(a.id, ['submitted', 'failed'], 90000)).status);
    const recoveredMs = Date.now() - killedAt;
    await L.sleep(1500);
    const after = (await L.http('GET', `${L.URLS.ingestion}/stats`)).body;
    out('kill-consumer', { applications: apps.length, finalStatuses: states, msFromKillToAllSubmitted: recoveredMs, redeliveredAndDeduped: after.duplicates, ...(await counts(ids)), newDlqMessages: (await topicCount('ingestion-parser.dlq')) - dlqBefore });
  },

  async poison() {
    svc('restart', 'ingestion', 'ENABLE_FAULTS=1');
    await waitUp('ingestion');
    await L.sleep(3000);
    const dlqBefore = await topicCount('ingestion-parser.dlq');
    const res = {};

    // handler fails every attempt: retry topics, then DLQ, then compensation
    const times = [];
    for (let i = 0; i < 3; i++) {
      const { apps } = await seedApps(1, 'Engineer. [[poison]]');
      const a = await L.waitStatus(apps[0].id, ['failed'], 40000);
      const log = Object.fromEntries(a.saga.map((s) => [s.step, s]));
      const first = JSON.parse(log.step_failed.detail).first_failed_at;
      times.push({
        applicationId: a.id,
        createdToCompensatedMs: new Date(log.compensated.at) - new Date(log.created.at),
        firstFailureToCompensatedMs: new Date(log.compensated.at) - new Date(first),
      });
    }
    res.parseFailure = times;
    res.dlqGrewBy = (await topicCount('ingestion-parser.dlq')) - dlqBefore;
    const dlq = await readAll('ingestion-parser.dlq');
    res.dlqSample = dlq.slice(-1).map((m) => ({ headers: Object.fromEntries(Object.entries(m.headers).map(([k, v]) => [k, v.toString()])) }));
    const freed = await L.db('applications_db').query('SELECT count(*)::int AS n FROM application_keys WHERE application_id = ANY($1)', [times.map((t) => t.applicationId)]);
    res.duplicateGuardRowsLeftAfterCompensation = freed.rows[0].n;

    // unparseable message produced straight onto the topic
    const producer = kafka.producer();
    await producer.connect();
    const dlq1 = await topicCount('ingestion-parser.dlq');
    await producer.send({ topic: 'application.submitted', messages: [{ key: 'x', value: 'this is not json' }, { key: 'y', value: JSON.stringify({ id: L.randomUUID(), type: 'application.submitted', occurred_at: new Date().toISOString(), payload: { application_id: 'nope' } }) }] });
    await producer.disconnect();
    await L.sleep(3000);
    res.malformedMessagesDeadLettered = (await topicCount('ingestion-parser.dlq')) - dlq1;
    const { apps: after } = await seedApps(1, 'Healthy resume after poison.');
    res.consumerStillHealthyAfterPoison = (await L.waitStatus(after[0].id, ['submitted', 'failed'], 20000)).status;

    // fails twice, succeeds on the third attempt
    const t0 = Date.now();
    const { apps: flaky } = await seedApps(1, 'Resume that parses on retry. [[flaky]]');
    const fa = await L.waitStatus(flaky[0].id, ['submitted', 'failed'], 40000);
    res.transientFailure = { finalStatus: fa.status, ms: Date.now() - t0 };

    // failure after the saga already reached the scored state (employer mailbox rejects)
    const { apps: bounce } = await seedApps(1, 'Healthy resume.', 'a@seeker.test', { employer_email: 'bounce@acme.test' });
    const b = await L.waitStatus(bounce[0].id, ['failed', 'submitted'], 40000);
    const bl = Object.fromEntries(b.saga.map((s) => [s.step, s]));
    const bFirst = JSON.parse(bl.step_failed.detail);
    res.notifyStepFailure = { finalStatus: b.status, failedStep: bFirst.step, firstFailureToCompensatedMs: new Date(bl.compensated.at) - new Date(bFirst.first_failed_at) };
    out('poison', res);
  },

  async duplicate() {
    const { listing, apps } = await seedApps(1, 'Engineer with Kafka experience.');
    const app = apps[0];
    await L.waitStatus(app.id, ['submitted'], 20000);
    const before = (await L.http('GET', `${L.URLS.ingestion}/stats`)).body.duplicates;
    const row = (await L.db('applications_db').query("SELECT id, payload FROM outbox WHERE type='application.submitted' AND payload->>'application_id' = $1", [app.id])).rows[0];
    const producer = kafka.producer();
    await producer.connect();
    const ev = JSON.stringify({ id: row.id, type: 'application.submitted', occurred_at: new Date().toISOString(), payload: row.payload });
    for (let i = 0; i < 5; i++) await producer.send({ topic: 'application.submitted', messages: [{ key: app.id, value: ev }] });
    await producer.disconnect();
    await L.sleep(4000);
    const res = { sameEventRedeliveredTimes: 5, ingestionDuplicatesSkipped: (await L.http('GET', `${L.URLS.ingestion}/stats`)).body.duplicates - before, ...(await counts([app.id])) };

    const applicant = L.randomUUID();
    const resume = await L.uploadResume(applicant);
    const key = L.randomUUID();
    const first = await L.apply(listing, applicant, resume, key);
    const replay = await L.apply(listing, applicant, resume, key);
    const otherKey = await L.apply(listing, applicant, resume);
    const otherBody = await L.apply(listing, applicant, await L.uploadResume(applicant), key);
    res.http = {
      firstApply: first.status,
      sameKeySameBody: { status: replay.status, sameApplicationId: replay.body.application_id === first.body.application_id, replayed: replay.body.replayed },
      newKeySameListing: otherKey.status,
      sameKeyDifferentBody: otherBody.status,
    };
    out('duplicate', res);
  },

  async storm() {
    const listings = [];
    for (let i = 0; i < 5; i++) listings.push(await L.createListing());
    await L.sleep(1500);
    const pairs = [];
    for (let i = 0; i < 100; i++) {
      const applicant = L.randomUUID();
      pairs.push({ applicant, listing: listings[i % 5], resume: await L.uploadResume(applicant) });
    }
    const t0 = Date.now();
    const results = [];
    // each pair is hit by 10 concurrent requests: half share one idempotency key, half use fresh keys
    const jobs = pairs.flatMap((p) => {
      const shared = L.randomUUID();
      return Array.from({ length: 10 }, (_, i) => () => L.apply(p.listing, p.applicant, p.resume, i % 2 ? shared : L.randomUUID()).then((r) => results.push(r.status), () => results.push('network_error')));
    });
    jobs.sort(() => Math.random() - 0.5);
    const workers = Array.from({ length: 100 }, async () => {
      for (let j = jobs.pop(); j; j = jobs.pop()) await j();
    });
    await Promise.all(workers);
    const ms = Date.now() - t0;
    await L.sleep(15000);
    const db = L.db('applications_db');
    const ids = pairs.map((p) => p.applicant);
    const perPair = await db.query("SELECT applicant_id, listing_id, count(*)::int n FROM applications WHERE applicant_id = ANY($1) GROUP BY 1,2", [ids]);
    const statuses = await db.query('SELECT status, count(*)::int n FROM applications WHERE applicant_id = ANY($1) GROUP BY 1', [ids]);
    const keys = await db.query('SELECT count(*)::int n FROM application_keys WHERE applicant_id = ANY($1)', [ids]);
    const dist = {};
    for (const s of results) dist[s] = (dist[s] ?? 0) + 1;
    const mails = await L.db('notifications_db').query("SELECT dedupe_key, count(*)::int n FROM emails WHERE dedupe_key LIKE 'employer:%' AND dedupe_key IN (SELECT 'employer:' || id::text FROM (SELECT unnest($1::text[]) AS id) t) GROUP BY 1", [(await db.query('SELECT id FROM applications WHERE applicant_id = ANY($1)', [ids])).rows.map((r) => r.id)]);
    out('retry-storm', {
      pairs: pairs.length, requestsPerPair: 10, totalRequests: results.length, wallMs: ms, httpStatusCounts: dist,
      applicationRows: perPair.rows.length, pairsWithMoreThanOneApplication: perPair.rows.filter((r) => r.n > 1).length,
      applicationKeyRows: keys.rows[0].n, statusCounts: Object.fromEntries(statuses.rows.map((r) => [r.status, r.n])),
      employerEmails: mails.rows.length, employerEmailsDuplicated: mails.rows.filter((r) => r.n > 1).length,
    });
  },

  async durability() {
    const producer = kafka.producer({ idempotent: true, maxInFlightRequests: 1 });
    await producer.connect();
    const runId = L.randomUUID().slice(0, 8);
    const acked = new Set();
    const failed = new Set();
    let seq = 0;
    let stop = false;
    const worker = async () => {
      while (!stop) {
        const n = seq++;
        try {
          await producer.send({ topic: 'durability.test', acks: -1, messages: [{ key: String(n), value: `${runId}:${n}` }] });
          acked.add(n);
        } catch (e) {
          failed.add(n);
        }
      }
    };
    // maxInFlightRequests 1 serialises one producer, so a single worker is enough
    const w = worker();
    const events = [];
    const mark = (e) => events.push({ tSec: Math.round((Date.now() - t0) / 100) / 10, event: e, acked: acked.size, failed: failed.size });
    const t0 = Date.now();
    await L.sleep(8000);
    mark('before stop');
    const adm0 = kafka.admin();
    await adm0.connect();
    const leadersBefore = (await adm0.fetchTopicMetadata({ topics: ['durability.test'] })).topics[0].partitions.map((p) => ({ partition: p.partitionId, leader: p.leader }));
    await adm0.disconnect();
    const victim = leadersBefore[0].leader;
    execSync(`docker stop openrole-kafka-${victim}-1`, { stdio: 'ignore' });
    mark(`broker ${victim} stopped`);
    await L.sleep(12000);
    mark(`broker ${victim} down for 12s`);
    execSync(`docker start openrole-kafka-${victim}-1`, { stdio: 'ignore' });
    mark(`broker ${victim} started`);
    await L.sleep(15000);
    mark('after restart');
    stop = true;
    await w;
    await producer.disconnect();
    const admin = kafka.admin();
    await admin.connect();
    const desc = await admin.describeGroups([]).catch(() => null);
    void desc;
    const meta = await admin.fetchTopicMetadata({ topics: ['durability.test'] });
    const isr = meta.topics[0].partitions.map((p) => ({ partition: p.partitionId, leader: p.leader, replicas: p.replicas.length, isr: p.isr.length }));
    await admin.disconnect();
    const msgs = await readAll('durability.test', 8000);
    const seen = new Map();
    for (const m of msgs) {
      const [r, n] = m.value.toString().split(':');
      if (r === runId) seen.set(Number(n), (seen.get(Number(n)) ?? 0) + 1);
    }
    const lost = [...acked].filter((n) => !seen.has(n));
    out('broker-restart', {
      stoppedBroker: victim, acks: 'all', minInsyncReplicas: 2, replicationFactor: 3, producedAcked: acked.size, sendFailures: failed.size,
      ackedButMissingAfterRestart: lost.length, duplicatesInLog: [...seen.values()].filter((v) => v > 1).length,
      failedButPresent: [...failed].filter((n) => seen.has(n)).length, leadersBeforeStop: leadersBefore, timeline: events, partitionsAfter: isr,
    });
  },
};

const name = process.argv[2];
if (!tests[name]) {
  console.error('usage: failure-tests.js ' + Object.keys(tests).join('|'));
  process.exit(2);
}
ensureHealthy().then(() => tests[name]()).then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });
