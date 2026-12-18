// Usage: node scripts/phase9/trace-coverage.js <chaos-result.json> [out.json]
// A submitted application's trace is complete when it holds spans from all five services and the final notification.sent consumer span.
const fs = require('fs');
const path = require('path');
const L = require('../phase5/lib');
const { fetchTraces } = require('./lib-jaeger');

const REQUIRED = ['applications', 'listings', 'ingestion', 'matching', 'notifications'];

(async () => {
  const src = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
  const from = new Date(src.startedAt).getTime() - 60000;
  const to = new Date(src.startedAt).getTime() + (src.config.seconds + 200) * 1000;
  const traces = await fetchTraces('applications', from, to, 10000);
  const byApp = new Map();
  for (const [traceId, spans] of traces) {
    const post = spans.find((s) => s.attrs['application.id']);
    if (post) byApp.set(post.attrs['application.id'], { traceId, spans });
  }
  const statuses = (await L.db('applications_db').query('SELECT id, status FROM applications WHERE id = ANY($1)', [src.applicationIds])).rows;
  const out = { source: path.basename(process.argv[2]), applications: statuses.length, submitted: 0, tracesFound: 0, complete: 0, incomplete: [], failedWithTrace: 0, failedTotal: 0 };
  for (const { id, status } of statuses) {
    const t = byApp.get(id);
    if (status === 'failed') {
      out.failedTotal++;
      if (t) out.failedWithTrace++;
      continue;
    }
    out.submitted++;
    if (!t) {
      out.incomplete.push({ id, reason: 'no trace found' });
      continue;
    }
    out.tracesFound++;
    const services = new Set(t.spans.map((s) => s.service));
    const missing = REQUIRED.filter((s) => !services.has(s));
    const closed = t.spans.some((s) => s.service === 'applications' && s.name === 'notification.sent process');
    if (!missing.length && closed) out.complete++;
    else out.incomplete.push({ id, traceId: t.traceId, missing, finalConsumerSpan: closed, spans: t.spans.length });
  }
  out.coveragePercent = out.submitted ? Number(((100 * out.complete) / out.submitted).toFixed(2)) : null;
  out.incompleteCount = out.incomplete.length;
  out.incomplete = out.incomplete.slice(0, 20);
  const dest = process.argv[3] || path.join(__dirname, '../../docs/benchmarks/phase-9-trace-coverage.json');
  fs.writeFileSync(dest, JSON.stringify(out, null, 1) + '\n');
  console.log(JSON.stringify(out, null, 1));
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
