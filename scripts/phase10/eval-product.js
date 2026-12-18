// Evaluates the serving path (pgvector + Postgres full-text + RRF) on the same labelled set, and times it.
// Needs: docker compose -f docker-compose.ai.yml up -d, ollama serve with nomic-embed-text.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const core = require('../../ai/src/core');

const set = require('./eval-data/eval-set.json');
const uuid = (s) => { const h = crypto.createHash('sha1').update(s).digest('hex'); return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`; };
const byId = Object.fromEntries(set.jobs.map((j) => [uuid(j.id), j]));
const K = 10;
const pct = (a, p) => [...a].sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(a.length * p))];
const mean = (a) => a.reduce((s, x) => s + x, 0) / a.length;

function score(ids, fam) {
  const top = ids.slice(0, K);
  const hits = top.filter((id) => byId[id].family === fam).length;
  const first = ids.findIndex((id) => byId[id].family === fam);
  return { p: hits / K, rr: first < 0 ? 0 : 1 / (first + 1) };
}

async function timeIt(n, fn) {
  const ts = [];
  for (let i = 0; i < n; i++) { const t = process.hrtime.bigint(); await fn(i); ts.push(Number(process.hrtime.bigint() - t) / 1e6); }
  return { p50: +pct(ts, 0.5).toFixed(1), p95: +pct(ts, 0.95).toFixed(1), mean: +mean(ts).toFixed(1) };
}

async function main() {
  await core.pool.query('TRUNCATE listing_embeddings');
  const idx = await core.indexListings(set.jobs.map((j) => ({ id: uuid(j.id), title: j.title, body: j.text })));
  console.log('indexed', idx);

  const out = { generated: new Date().toISOString(), index: idx, quality: {}, latency: {} };
  const queries = set.queries.filter((q) => q.split === 'test');
  for (const mode of ['keyword', 'vector', 'hybrid']) {
    const rows = [];
    for (const q of queries) rows.push(score((await core.search(q.text, 50, mode)).results.map((r) => r.listing_id), q.family));
    out.quality[`search/${mode}`] = { n: rows.length, p10: +mean(rows.map((r) => r.p)).toFixed(4), mrr: +mean(rows.map((r) => r.rr)).toFixed(4) };
  }
  for (const [label, list] of [['resume', set.resumes.filter((r) => r.split === 'test')], ['stress', set.stress]]) {
    const rows = [];
    for (const r of list) rows.push(score((await core.match(r.text, null, 50)).results.map((x) => x.listing_id), r.family));
    out.quality[`match/${label}`] = { n: rows.length, p10: +mean(rows.map((r) => r.p)).toFixed(4), mrr: +mean(rows.map((r) => r.rr)).toFixed(4) };
  }

  const qs = set.queries;
  out.latency.searchHybridCold = await timeIt(qs.length, (i) => core.search(qs[i].text + ' ' + i, 10, 'hybrid'));
  out.latency.searchHybridCached = await timeIt(qs.length, (i) => core.search(qs[i].text + ' ' + i, 10, 'hybrid'));
  out.latency.searchKeywordOnly = await timeIt(qs.length, (i) => core.search(qs[i].text, 10, 'keyword'));
  out.latency.matchCold = await timeIt(20, (i) => core.match(set.resumes[i].text + ' x' + i, null, 10));

  // fallback: Ollama unreachable
  const saved = process.env.OLLAMA_HOST;
  out.fallback = {};
  const ollama = require('../../ai/src/ollama');
  const origFetch = global.fetch;
  global.fetch = async () => { throw new Error('connection refused'); };
  const rows = [];
  for (const r of set.resumes.filter((x) => x.split === 'test')) rows.push(score((await core.match(r.text + ' z', null, 50)).results.map((x) => x.listing_id), r.family));
  const kw = [];
  for (const q of queries) { const res = await core.search(q.text + ' z', 50, 'hybrid'); kw.push({ mode: res.mode, ...score(res.results.map((r) => r.listing_id), q.family) }); }
  global.fetch = origFetch;
  out.fallback = {
    matchHash: { p10: +mean(rows.map((r) => r.p)).toFixed(4) },
    searchModes: [...new Set(kw.map((k) => k.mode))],
    searchKeyword: { p10: +mean(kw.map((r) => r.p)).toFixed(4), mrr: +mean(kw.map((r) => r.rr)).toFixed(4) },
  };

  // exact vs HNSW agreement on the real index (small table, so mostly a sanity check)
  const probe = await core.embedCached(queries[0].text, 'query');
  const lit = `[${probe.join(',')}]`;
  const hnsw = (await core.pool.query('SELECT listing_id FROM listing_embeddings ORDER BY embedding <=> $1::vector LIMIT 10', [lit])).rows.map((r) => r.listing_id);
  await core.pool.query('SET enable_indexscan = off');
  const exact = (await core.pool.query('SELECT listing_id FROM listing_embeddings ORDER BY embedding <=> $1::vector LIMIT 10', [lit])).rows.map((r) => r.listing_id);
  out.hnswVsExactOverlapTop10 = hnsw.filter((x) => exact.includes(x)).length;

  const file = process.argv[2];
  if (file) fs.writeFileSync(path.resolve(file), JSON.stringify(out, null, 1));
  console.log(JSON.stringify(out, null, 1));
  await core.pool.end();
}
main().catch((e) => { console.error(e); process.exit(1); });
