const crypto = require('crypto');
const { Pool } = require('pg');
const { embedBatch, generate, EMBED_MODEL, GEN_MODELS } = require('./ollama');
const { hashEmbed, cosine } = require('./hashvec');
const { copyRatio, COPY_FLAG, clean, SYSTEM, buildPrompt, sanitizeOutput, isSuspicious } = require('./safety');

const pool = new Pool({ connectionString: process.env.AI_DB_URL ?? 'postgres://openrole:openrole_dev@localhost:5490/ai_db', max: 8 });
const GEN_TIMEOUT_MS = Number(process.env.GEN_TIMEOUT_MS ?? 20000);
const CACHE_TTL_MS = 10 * 60 * 1000;
const CACHE_MAX = 2000;

const stats = { embedCalls: 0, cacheHits: 0, embedFallbacks: 0, explainByModel: {}, explainTemplate: 0, explainBlocked: 0 };

const cache = new Map();
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

async function embedCached(text, kind) {
  const key = `${EMBED_MODEL}:${kind}:${sha(text)}`;
  const hit = cache.get(key);
  if (hit && hit.exp > Date.now()) {
    stats.cacheHits++;
    return hit.vec;
  }
  stats.embedCalls++;
  const [vec] = await embedBatch([clean(text)], kind);
  if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value);
  cache.set(key, { vec, exp: Date.now() + CACHE_TTL_MS });
  return vec;
}

const lit = (v) => `[${v.join(',')}]`;

async function indexListings(listings, batch = 16) {
  const t0 = Date.now();
  for (let i = 0; i < listings.length; i += batch) {
    const part = listings.slice(i, i + batch);
    const vecs = await embedBatch(part.map((l) => `${l.title}. ${l.body}`), 'document');
    for (let j = 0; j < part.length; j++) {
      await pool.query(
        `INSERT INTO listing_embeddings (listing_id, title, body, model, embedding) VALUES ($1,$2,$3,$4,$5)
         ON CONFLICT (listing_id) DO UPDATE SET title = EXCLUDED.title, body = EXCLUDED.body, model = EXCLUDED.model, embedding = EXCLUDED.embedding, indexed_at = now()`,
        [part[j].id, clean(part[j].title), clean(part[j].body), EMBED_MODEL, lit(vecs[j])],
      );
    }
  }
  return { indexed: listings.length, ms: Date.now() - t0 };
}

const orQuery = (q) => (clean(q).toLowerCase().match(/[a-z0-9]{2,}/g) ?? []).join(' | ');

async function keywordSearch(q, limit) {
  const tsq = orQuery(q);
  if (!tsq) return [];
  const { rows } = await pool.query(
    `SELECT listing_id, title, ts_rank(tsv, to_tsquery('english', $1)) AS rank FROM listing_embeddings
     WHERE tsv @@ to_tsquery('english', $1) ORDER BY rank DESC LIMIT $2`,
    [tsq, limit],
  );
  return rows;
}

async function vectorSearch(vec, limit) {
  const { rows } = await pool.query(
    `SELECT listing_id, title, 1 - (embedding <=> $1::vector) AS sim FROM listing_embeddings ORDER BY embedding <=> $1::vector LIMIT $2`,
    [lit(vec), limit],
  );
  return rows;
}

function rrf(lists, k = 60) {
  const score = new Map();
  const title = new Map();
  for (const list of lists) {
    list.forEach((r, i) => {
      score.set(r.listing_id, (score.get(r.listing_id) ?? 0) + 1 / (k + i + 1));
      title.set(r.listing_id, r.title);
    });
  }
  return [...score.entries()].sort((a, b) => b[1] - a[1]).map(([listing_id, s]) => ({ listing_id, title: title.get(listing_id), score: s }));
}

async function search(q, limit = 10, mode = 'hybrid') {
  const pool_n = 50;
  let vecRows = [];
  let usedMode = mode;
  if (mode !== 'keyword') {
    try {
      vecRows = await vectorSearch(await embedCached(q, 'query'), pool_n);
    } catch {
      stats.embedFallbacks++;
      usedMode = 'keyword';
    }
  }
  if (usedMode === 'vector') return { mode: usedMode, results: vecRows.slice(0, limit).map((r) => ({ listing_id: r.listing_id, title: r.title, score: Number(r.sim) })) };
  const kw = await keywordSearch(q, pool_n);
  if (usedMode === 'keyword') return { mode: usedMode, results: kw.slice(0, limit).map((r) => ({ listing_id: r.listing_id, title: r.title, score: Number(r.rank) })) };
  return { mode: usedMode, results: rrf([vecRows, kw]).slice(0, limit) };
}

// flag only: the score is left alone and a person decides
const withFlag = (r, resume, score) => ({ listing_id: r.listing_id, title: r.title, score, copy_suspected: copyRatio(resume, r.body) >= COPY_FLAG });

async function match(resumeText, listingIds, limit = 10) {
  const ids = listingIds?.length ? listingIds : null;
  try {
    const vec = await embedCached(resumeText, 'query');
    const { rows } = await pool.query(
      `SELECT listing_id, title, body, 1 - (embedding <=> $1::vector) AS score FROM listing_embeddings
       ${ids ? 'WHERE listing_id = ANY($3::uuid[])' : ''} ORDER BY embedding <=> $1::vector LIMIT $2`,
      ids ? [lit(vec), limit, ids] : [lit(vec), limit],
    );
    return { mode: 'embedding', results: rows.map((r) => withFlag(r, resumeText, Number(r.score))) };
  } catch (e) {
    if (e.code && String(e.code).length === 5) throw e;
    stats.embedFallbacks++;
    const { rows } = await pool.query(`SELECT listing_id, title, body FROM listing_embeddings ${ids ? 'WHERE listing_id = ANY($1::uuid[])' : ''}`, ids ? [ids] : []);
    const rv = hashEmbed(clean(resumeText));
    const scored = rows.map((r) => withFlag(r, resumeText, cosine(rv, hashEmbed(`${r.title} ${r.body}`))));
    scored.sort((a, b) => b.score - a.score);
    return { mode: 'fallback-hash', results: scored.slice(0, limit) };
  }
}

const STOP = new Set('the and for with you our are will your have has from that this their who can all any not but out into over per use more'.split(' '));
const terms = (s) => new Set((s.toLowerCase().match(/[a-z0-9+#]{3,}/g) ?? []).filter((t) => !STOP.has(t)));

function templateExplanation(resume, listing) {
  const r = terms(resume);
  const shared = [...terms(listing)].filter((t) => r.has(t)).slice(0, 8);
  return shared.length
    ? `The resume and the listing share these terms: ${shared.join(', ')}. This is a keyword overlap summary, not a model-written explanation.`
    : 'The resume and the listing share no distinctive terms. This is a keyword overlap summary, not a model-written explanation.';
}

async function explain(resumeText, listingId) {
  const { rows } = await pool.query('SELECT title, body FROM listing_embeddings WHERE listing_id = $1', [listingId]);
  if (!rows[0]) return null;
  const listing = `${rows[0].title}. ${rows[0].body}`;
  const prompt = buildPrompt(resumeText, listing);
  for (const model of GEN_MODELS) {
    try {
      const text = sanitizeOutput(await generate(model, SYSTEM, prompt, GEN_TIMEOUT_MS));
      if (!text) continue;
      if (isSuspicious(text)) {
        stats.explainBlocked++;
        break;
      }
      stats.explainByModel[model] = (stats.explainByModel[model] ?? 0) + 1;
      return { source: model, explanation: text };
    } catch {
      continue;
    }
  }
  stats.explainTemplate++;
  return { source: 'template', explanation: templateExplanation(resumeText, listing) };
}

module.exports = { pool, indexListings, search, match, explain, embedCached, templateExplanation, stats, orQuery };
