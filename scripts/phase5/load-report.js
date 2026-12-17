// Usage: node load-report.js <mult> <startIso> <k6SummaryPath> <lagPath>
const fs = require('fs');
const L = require('./lib');

const [mult, start, k6Path, lagPath] = process.argv.slice(2);
const pct = (a, p) => (a.length ? a[Math.min(a.length - 1, Math.floor((p / 100) * a.length))] : null);

(async () => {
  const db = L.db('applications_db');
  const st = await db.query('SELECT status, count(*)::int n FROM applications WHERE created_at >= $1 GROUP BY 1', [start]);
  const lat = await db.query(
    `SELECT extract(epoch FROM (c.at - s.at)) * 1000 AS ms FROM saga_log s JOIN saga_log c ON c.application_id = s.application_id AND c.step = 'completed'
     WHERE s.step = 'created' AND s.at >= $1 ORDER BY ms`, [start]);
  const span = await db.query("SELECT min(at) a, max(at) b FROM saga_log WHERE step = 'created' AND at >= $1", [start]);
  const last = await db.query("SELECT max(at) m FROM saga_log WHERE step IN ('completed', 'compensated') AND at >= $1", [start]);
  const ms = lat.rows.map((r) => Number(r.ms));
  const dups = await db.query('SELECT count(*)::int n FROM (SELECT listing_id, applicant_id FROM applications WHERE created_at >= $1 GROUP BY 1,2 HAVING count(*) > 1) t', [start]);
  const comp = await db.query("SELECT count(*)::int n FROM saga_log WHERE step = 'compensated' AND at >= $1", [start]);

  const lag = fs.readFileSync(lagPath, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((s) => s.lag && s.t >= start);
  const groups = Object.keys(lag[0]?.lag ?? {});
  const lagSummary = Object.fromEntries(groups.map((g) => {
    const series = lag.map((s) => s.lag[g]);
    const peakIdx = series.indexOf(Math.max(...series));
    const lastBusy = series.map((v, i) => (v > 0 ? i : -1)).reduce((a, b) => Math.max(a, b), -1);
    return [g, { peak: Math.max(...series), peakAtSec: peakIdx, lastNonZeroSec: lastBusy }];
  }));

  const k6 = JSON.parse(fs.readFileSync(k6Path, 'utf8')).metrics;
  const g = (m, k) => k6[m]?.[k] ?? k6[m]?.values?.[k];
  const created = st.rows.reduce((s, r) => s + r.n, 0);
  const completedWindowSec = (new Date(last.rows[0].m) - new Date(span.rows[0].a)) / 1000;
  const res = {
    multiplier: Number(mult), startedAt: start,
    k6: {
      iterationsPerSec: g('iterations', 'rate'), httpReqs: g('http_reqs', 'count'), httpFailedRate: (g('http_req_failed', 'value') ?? g('http_req_failed', 'rate')),
      httpP95Ms: g('http_req_duration', 'p(95)'), httpAvgMs: g('http_req_duration', 'avg'), httpMaxMs: g('http_req_duration', 'max'),
      droppedIterations: g('dropped_iterations', 'count') ?? 0, checks: g('checks', 'passes') + '/' + (g('checks', 'passes') + g('checks', 'fails')),
    },
    applications: {
      created, statusCounts: Object.fromEntries(st.rows.map((r) => [r.status, r.n])), duplicatePairs: dups.rows[0].n, compensated: comp.rows[0].n,
      createdToCompletedMs: { p50: pct(ms, 50), p95: pct(ms, 95), p99: pct(ms, 99), max: ms[ms.length - 1] ?? null },
      firstCreatedToLastCompletedSec: completedWindowSec, endToEndThroughputPerSec: created / completedWindowSec,
    },
    consumerLag: lagSummary,
  };
  fs.writeFileSync(`${__dirname}/../../docs/benchmarks/phase-5-load-${mult}x.json`, JSON.stringify(res, null, 2) + '\n');
  console.log(JSON.stringify(res, null, 2));
  process.exit(0);
})();
