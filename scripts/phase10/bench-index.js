// HNSW build time, query latency and recall at a larger size. Vectors are the 196 real job embeddings plus Gaussian noise,
// so they are clustered like real data but the content is synthetic. Latency and recall only; not a quality result.
const fs = require('fs');
const path = require('path');
const core = require('../../ai/src/core');

const N = Number(process.argv[2] ?? 20000);
const norm = (v) => { const n = Math.sqrt(v.reduce((s, x) => s + x * x, 0)); return v.map((x) => x / n); };
const gauss = () => Math.sqrt(-2 * Math.log(1 - Math.random())) * Math.cos(2 * Math.PI * Math.random());
const pct = (a, p) => [...a].sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(a.length * p))];

async function main() {
  const base = (await core.pool.query('SELECT embedding::text AS e FROM listing_embeddings')).rows.map((r) => JSON.parse(r.e));
  const c = await core.pool.connect();
  await c.query('DROP TABLE IF EXISTS bench_vectors');
  await c.query('CREATE TABLE bench_vectors (id serial PRIMARY KEY, embedding vector(768) NOT NULL)');
  const t0 = Date.now();
  for (let i = 0; i < N; i += 250) {
    const vals = [];
    for (let j = 0; j < Math.min(250, N - i); j++) {
      const b = base[Math.floor(Math.random() * base.length)];
      vals.push(`('[${norm(b.map((x) => x + gauss() * 0.01)).join(',')}]')`);
    }
    await c.query(`INSERT INTO bench_vectors (embedding) VALUES ${vals.join(',')}`);
  }
  const loadMs = Date.now() - t0;
  await c.query('SET maintenance_work_mem = "128MB"');
  const t1 = Date.now();
  await c.query('CREATE INDEX bench_hnsw ON bench_vectors USING hnsw (embedding vector_cosine_ops) WITH (m = 16, ef_construction = 64)');
  const buildMs = Date.now() - t1;
  const size = (await c.query("SELECT pg_size_pretty(pg_relation_size('bench_hnsw')) AS idx, pg_size_pretty(pg_relation_size('bench_vectors')) AS tbl")).rows[0];

  const queries = Array.from({ length: 100 }, () => norm(base[Math.floor(Math.random() * base.length)].map((x) => x + gauss() * 0.02)));
  const run = async (ef) => {
    await c.query(`SET hnsw.ef_search = ${ef}`);
    const ts = [];
    const results = [];
    for (const q of queries) {
      const t = process.hrtime.bigint();
      const r = await c.query('SELECT id FROM bench_vectors ORDER BY embedding <=> $1::vector LIMIT 10', [`[${q.join(',')}]`]);
      ts.push(Number(process.hrtime.bigint() - t) / 1e6);
      results.push(r.rows.map((x) => x.id));
    }
    return { ts, results };
  };
  await run(40);
  await c.query('SET enable_indexscan = off');
  const exact = [];
  const exactTs = [];
  for (const q of queries.slice(0, 30)) {
    const t = process.hrtime.bigint();
    exact.push((await c.query('SELECT id FROM bench_vectors ORDER BY embedding <=> $1::vector LIMIT 10', [`[${q.join(',')}]`])).rows.map((x) => x.id));
    exactTs.push(Number(process.hrtime.bigint() - t) / 1e6);
  }
  await c.query('SET enable_indexscan = on');
  const out = { generated: new Date().toISOString(), rows: N, dim: 768, loadMs, buildMs, size, exactScan: { p50: +pct(exactTs, 0.5).toFixed(1), p95: +pct(exactTs, 0.95).toFixed(1) }, hnsw: {} };
  await run(40);
  for (const ef of [40, 100]) {
    const { ts, results } = await run(ef);
    const recall = results.slice(0, 30).reduce((s, r, i) => s + r.filter((x) => exact[i].includes(x)).length / 10, 0) / 30;
    out.hnsw[`ef_search=${ef}`] = { p50: +pct(ts, 0.5).toFixed(1), p95: +pct(ts, 0.95).toFixed(1), recallAt10vsExact: +recall.toFixed(3) };
  }
  await c.query('DROP TABLE bench_vectors');
  c.release();
  if (process.argv[3]) fs.writeFileSync(path.resolve(process.argv[3]), JSON.stringify(out, null, 1));
  console.log(JSON.stringify(out, null, 1));
  await core.pool.end();
}
main().catch((e) => { console.error(e); process.exit(1); });
