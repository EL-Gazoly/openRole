// Usage: node scripts/phase9/orphans.js <chaos-result.json>
// Counts compensated (failed) applications that still have a score row in matching_db.
const L = require('../phase5/lib');
const r = require(require('path').resolve(process.argv[2]));
(async () => {
  const failed = (await L.db('applications_db').query("SELECT id FROM applications WHERE id = ANY($1) AND status = 'failed'", [r.applicationIds])).rows.map((x) => x.id);
  const scores = await L.db('matching_db').query('SELECT count(*)::int AS n FROM application_scores WHERE application_id = ANY($1)', [failed]);
  const sent = await L.db('applications_db').query("SELECT count(*)::int AS n FROM applications WHERE id = ANY($1) AND status = 'submitted'", [r.applicationIds]);
  const out = { experiment: r.experiment, run: process.argv[2].split('/').pop(), failed: failed.length, submitted: sent.rows[0].n, orphanScoreRows: scores.rows[0].n };
  console.log(JSON.stringify(out));
  process.exit(0);
})();
