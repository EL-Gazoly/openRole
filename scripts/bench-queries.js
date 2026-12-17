const { Pool } = require('../apps/api/node_modules/pg');

const label = process.argv[2] || 'run';
const runs = Number(process.argv[3] || 5);
const pool = new Pool({
  connectionString: process.env.DATABASE_URL || 'postgres://openrole:openrole_dev@localhost:5440/openrole',
});

async function pickParams() {
  const listing = await pool.query(
    `SELECT l.id, l.employer_id FROM listings l
      WHERE l.slug LIKE 'bulk-%' AND l.status = 'published' ORDER BY l.created_at DESC OFFSET 1000 LIMIT 1`,
  );
  const applicant = await pool.query(
    `SELECT id FROM users WHERE email = 'seeker777@openrole.test'`,
  );
  return {
    listingId: listing.rows[0].id,
    employerId: listing.rows[0].employer_id,
    applicantId: applicant.rows[0].id,
  };
}

function queries(p) {
  return [
    {
      name: 'browse latest published',
      sql: `SELECT id, title FROM listings WHERE status = 'published' ORDER BY published_at DESC LIMIT 20`,
    },
    {
      name: 'browse category + country',
      sql: `SELECT id, title FROM listings WHERE status = 'published' AND category_id = 3 AND country = 'EG'
            ORDER BY published_at DESC LIMIT 20`,
    },
    {
      name: 'full-text search',
      sql: `SELECT id, title FROM listings
             WHERE status = 'published' AND search_vector @@ websearch_to_tsquery('english', 'principal data analyst')
             ORDER BY published_at DESC LIMIT 20`,
    },
    {
      name: 'employer dashboard',
      sql: `SELECT id, title, status FROM listings WHERE employer_id = '${p.employerId}' ORDER BY created_at DESC LIMIT 50`,
    },
    {
      name: 'applications for one listing',
      sql: `SELECT id, status FROM applications WHERE listing_id = '${p.listingId}'`,
    },
    {
      name: 'applicant history',
      sql: `SELECT id, listing_id, status FROM applications WHERE applicant_id = '${p.applicantId}'
            ORDER BY created_at DESC LIMIT 20`,
    },
    {
      name: 'applications in last 30 days by status',
      sql: `SELECT status, count(*) FROM applications WHERE created_at >= now() - interval '30 days' GROUP BY status`,
    },
    {
      name: 'expiry sweep',
      sql: `SELECT id FROM listings WHERE status = 'published' AND expires_at < now() + interval '3 days'`,
    },
  ];
}

async function measure(sql) {
  const times = [];
  let buffers = 0;
  let plan;
  for (let i = 0; i < runs; i++) {
    const { rows } = await pool.query(`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${sql}`);
    plan = rows[0]['QUERY PLAN'][0];
    times.push(plan['Execution Time']);
    buffers = (plan.Plan['Shared Hit Blocks'] || 0) + (plan.Plan['Shared Read Blocks'] || 0);
  }
  times.sort((a, b) => a - b);
  return { median: times[Math.floor(times.length / 2)], buffers, plan };
}

function nodeSummary(node, acc = new Set()) {
  acc.add(node['Node Type'] + (node['Index Name'] ? `(${node['Index Name']})` : ''));
  for (const child of node.Plans || []) nodeSummary(child, acc);
  return acc;
}

(async () => {
  const params = await pickParams();
  const results = [];
  for (const q of queries(params)) {
    const r = await measure(q.sql);
    const parts = JSON.stringify(r.plan).match(/"Relation Name":"listings_\d+_\d+|"Relation Name":"applications_\d+_\d+/g);
    results.push({
      query: q.name,
      median_ms: Number(r.median.toFixed(2)),
      buffers: r.buffers,
      partitions_scanned: parts ? new Set(parts).size : 0,
      plan_nodes: [...nodeSummary(r.plan.Plan)].slice(0, 4).join(' > '),
    });
  }
  console.log(JSON.stringify({ label, runs, results }, null, 2));
  await pool.end();
})();
