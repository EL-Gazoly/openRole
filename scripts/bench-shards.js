const fs = require('fs');
const { shards, single, citus, shardFor } = require('./shard-lib');

const mode = process.argv[2] || 'app';
const runs = Number(process.argv[3] || 50);
const seed = JSON.parse(fs.readFileSync('/tmp/shard-seed.json'));

const sql = {
  dashboard: `SELECT id, title, status FROM listings WHERE employer_id = $1 ORDER BY created_at DESC LIMIT 50`,
  listingApps: `SELECT id, status FROM applications WHERE employer_id = $1 AND listing_id = $2`,
  newest: `SELECT id, title, published_at FROM listings WHERE status = 'published' ORDER BY published_at DESC LIMIT 20`,
  byCategory: `SELECT category_id, count(*)::int AS n FROM listings WHERE status = 'published' GROUP BY category_id`,
  applicantHistory: `SELECT id, listing_id, created_at FROM applications WHERE applicant_id = $1 ORDER BY created_at DESC LIMIT 20`,
};

const direct = (pool) => ({
  dashboard: async () => (await pool.query(sql.dashboard, [seed.bigEmployer])).rows,
  listingApps: async () => (await pool.query(sql.listingApps, [seed.bigEmployer, seed.bigListing])).rows,
  newest: async () => (await pool.query(sql.newest)).rows,
  byCategory: async () => (await pool.query(sql.byCategory)).rows,
  applicantHistory: async () => (await pool.query(sql.applicantHistory, [seed.applicant])).rows,
});

const scatter = {
  dashboard: async () => (await shardFor(seed.bigEmployer).query(sql.dashboard, [seed.bigEmployer])).rows,
  listingApps: async () => (await shardFor(seed.bigEmployer).query(sql.listingApps, [seed.bigEmployer, seed.bigListing])).rows,
  newest: async () => {
    const parts = await Promise.all(shards.map((s) => s.query(sql.newest)));
    return parts.flatMap((p) => p.rows).sort((a, b) => b.published_at - a.published_at).slice(0, 20);
  },
  byCategory: async () => {
    const parts = await Promise.all(shards.map((s) => s.query(sql.byCategory)));
    const totals = new Map();
    for (const row of parts.flatMap((p) => p.rows)) totals.set(row.category_id, (totals.get(row.category_id) || 0) + row.n);
    return [...totals];
  },
  applicantHistory: async () => {
    const parts = await Promise.all(shards.map((s) => s.query(sql.applicantHistory, [seed.applicant])));
    return parts.flatMap((p) => p.rows).sort((a, b) => b.created_at - a.created_at).slice(0, 20);
  },
};

const impl = { app: scatter, single: direct(single), citus: direct(citus) }[mode];

async function time(fn) {
  const t = process.hrtime.bigint();
  await fn();
  return Number(process.hrtime.bigint() - t) / 1e6;
}

(async () => {
  const results = [];
  for (const name of Object.keys(sql)) {
    for (let i = 0; i < 5; i++) await impl[name]();
    const times = [];
    for (let i = 0; i < runs; i++) times.push(await time(impl[name]));
    times.sort((a, b) => a - b);
    results.push({
      query: name,
      p50_ms: Number(times[Math.floor(runs * 0.5)].toFixed(2)),
      p95_ms: Number(times[Math.floor(runs * 0.95)].toFixed(2)),
    });
  }
  console.log(JSON.stringify({ mode, runs, dataset: seed, results }, null, 2));
  process.exit(0);
})();
