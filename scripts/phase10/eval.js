// Offline retrieval evaluation on the labelled set. In-memory cosine, so models can be compared without a database.
// Usage: node scripts/phase10/eval.js [--models nomic-embed-text,all-minilm] [--out docs/benchmarks/phase-10-eval.json]
const fs = require('fs');
const path = require('path');
const { embedBatch } = require('../../ai/src/ollama');
const { hashEmbed, cosine } = require('../../ai/src/hashvec');

const arg = (n, d) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : d; };
const models = arg('--models', 'nomic-embed-text,all-minilm').split(',');
const outFile = arg('--out', null);
const set = require('./eval-data/eval-set.json');
const adj = set.families;
const K = 10;

const rel = (fam, job) => (job.family === fam ? 2 : adj[fam].includes(job.family) || adj[job.family].includes(fam) ? 1 : 0);

function metrics(ranked, fam, jobsById) {
  const top = ranked.slice(0, K);
  const relevantTotal = Object.values(jobsById).filter((j) => j.family === fam).length;
  const hits = top.filter((id) => jobsById[id].family === fam).length;
  const firstHit = ranked.findIndex((id) => jobsById[id].family === fam);
  const gain = (id) => [0, 0.5, 1][rel(fam, jobsById[id])];
  const dcg = top.reduce((s, id, i) => s + gain(id) / Math.log2(i + 2), 0);
  const ideal = Object.values(jobsById).map((j) => [0, 0.5, 1][rel(fam, j)]).sort((a, b) => b - a).slice(0, K);
  const idcg = ideal.reduce((s, g, i) => s + g / Math.log2(i + 2), 0);
  return { p: hits / K, r: hits / relevantTotal, rr: firstHit < 0 ? 0 : 1 / (firstHit + 1), ndcg: dcg / idcg };
}

const mean = (a, k) => a.reduce((s, x) => s + x[k], 0) / a.length;
function summarize(rows) {
  return { n: rows.length, p10: +mean(rows, 'p').toFixed(4), recall10: +mean(rows, 'r').toFixed(4), mrr: +mean(rows, 'rr').toFixed(4), ndcg10: +mean(rows, 'ndcg').toFixed(4) };
}

// plain keyword baseline: OR-query, term frequency weighted by inverse document frequency
const tokens = (s) => s.toLowerCase().match(/[a-z0-9+#]{2,}/g) ?? [];
function makeBm25(docs) {
  const tf = docs.map((d) => { const m = new Map(); tokens(d).forEach((t) => m.set(t, (m.get(t) ?? 0) + 1)); return m; });
  const df = new Map();
  tf.forEach((m) => m.forEach((_, t) => df.set(t, (df.get(t) ?? 0) + 1)));
  const len = tf.map((m) => [...m.values()].reduce((a, b) => a + b, 0));
  const avg = len.reduce((a, b) => a + b, 0) / len.length;
  return (q) => tf.map((m, i) => tokens(q).reduce((s, t) => {
    const f = m.get(t) ?? 0;
    if (!f) return s;
    const idf = Math.log(1 + (docs.length - df.get(t) + 0.5) / (df.get(t) + 0.5));
    return s + idf * (f * 2.2) / (f + 1.2 * (0.25 + 0.75 * len[i] / avg));
  }, 0));
}

function rrf(rankings, k = 60) {
  const s = new Map();
  rankings.forEach((r) => r.forEach((id, i) => s.set(id, (s.get(id) ?? 0) + 1 / (k + i + 1))));
  return [...s.entries()].sort((a, b) => b[1] - a[1]).map(([id]) => id);
}

async function embedAll(model, texts, kind) {
  const out = [];
  for (let i = 0; i < texts.length; i += 32) out.push(...(await embedBatch(texts.slice(i, i + 32), kind, model, 120000)));
  return out;
}

async function main() {
  const jobsById = Object.fromEntries(set.jobs.map((j) => [j.id, j]));
  const jobTexts = set.jobs.map((j) => j.text);
  const bm25 = makeBm25(jobTexts);
  const hashJobs = jobTexts.map(hashEmbed);
  const rankBy = (scores) => scores.map((s, i) => [s, set.jobs[i].id]).sort((a, b) => b[0] - a[0]).map((x) => x[1]);

  const tasks = [
    ...set.resumes.map((r) => ({ kind: 'resume', ...r })),
    ...set.queries.map((q) => ({ kind: 'query', ...q })),
    ...set.stress.map((r) => ({ kind: 'stress', split: 'test', ...r })),
  ];
  const systems = { 'hash-128 (Phase 5)': (t) => rankBy(hashJobs.map((v) => cosine(hashEmbed(t.text), v))), 'bm25 keyword': (t) => rankBy(bm25(t.text)) };
  const timing = {};
  const modelVecs = {};
  for (const m of models) {
    const t0 = Date.now();
    const jv = await embedAll(m, jobTexts, 'document');
    const tj = Date.now() - t0;
    const t1 = Date.now();
    const tv = await embedAll(m, tasks.map((t) => t.text), 'query');
    timing[m] = { dim: jv[0].length, jobEmbedMs: tj, jobEmbedMsPerDoc: +(tj / jobTexts.length).toFixed(1), taskEmbedMs: Date.now() - t1, taskEmbedMsPerText: +((Date.now() - t1) / tasks.length).toFixed(1) };
    modelVecs[m] = { jv, tv };
    systems[m] = (t) => rankBy(jv.map((v) => cosine(tv[tasks.indexOf(t)], v)));
    systems[`${m} + bm25 (RRF)`] = (t) => rrf([rankBy(jv.map((v) => cosine(tv[tasks.indexOf(t)], v))), rankBy(bm25(t.text))]);
  }

  const result = { generated: new Date().toISOString(), data: { jobs: set.jobs.length, resumes: set.resumes.length, queries: set.queries.length, note: 'synthetic, template-generated; labels are by role family' }, timing, systems: {} };
  for (const [name, fn] of Object.entries(systems)) {
    const rows = tasks.map((t) => ({ ...t, ...metrics(fn(t), t.family, jobsById) }));
    result.systems[name] = {};
    for (const kind of ['resume', 'query', 'stress']) {
      for (const split of ['dev', 'test', 'all']) {
        const sel = rows.filter((r) => r.kind === kind && (split === 'all' || r.split === split));
        result.systems[name][`${kind}/${split}`] = summarize(sel);
      }
    }
  }
  if (outFile) fs.writeFileSync(path.resolve(outFile), JSON.stringify(result, null, 1));
  console.log('system'.padEnd(34), 'set'.padEnd(14), 'P@10   R@10   MRR    nDCG@10');
  for (const [name, r] of Object.entries(result.systems)) {
    for (const k of ['resume/test', 'query/test', 'stress/all']) {
      const s = r[k];
      console.log(name.padEnd(34), k.padEnd(14), [s.p10, s.recall10, s.mrr, s.ndcg10].map((x) => x.toFixed(3)).join('  '));
    }
  }
  console.log(JSON.stringify(timing));
}

main().catch((e) => { console.error(e); process.exit(1); });
