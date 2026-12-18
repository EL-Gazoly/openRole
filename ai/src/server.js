const http = require('http');
const { indexListings, search, match, explain, stats, pool } = require('./core');

const PORT = Number(process.env.PORT ?? 4107);
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function route(req, url, body) {
  if (req.method === 'GET' && url.pathname === '/healthz') {
    await pool.query('SELECT 1');
    return [200, { ok: true }];
  }
  if (req.method === 'GET' && url.pathname === '/stats') return [200, stats];
  if (req.method === 'POST' && url.pathname === '/index') {
    if (!Array.isArray(body?.listings)) return [400, { error: 'listings array required' }];
    return [200, await indexListings(body.listings)];
  }
  if (req.method === 'GET' && url.pathname === '/search') {
    const q = url.searchParams.get('q');
    if (!q) return [400, { error: 'q required' }];
    const limit = Math.min(Number(url.searchParams.get('limit') ?? 10), 50);
    return [200, await search(q, limit, url.searchParams.get('mode') ?? 'hybrid')];
  }
  if (req.method === 'POST' && url.pathname === '/match') {
    if (typeof body?.resume_text !== 'string') return [400, { error: 'resume_text required' }];
    if (body.listing_ids && !body.listing_ids.every((i) => uuid.test(i))) return [400, { error: 'bad listing id' }];
    return [200, await match(body.resume_text, body.listing_ids, Math.min(Number(body.limit ?? 10), 50))];
  }
  if (req.method === 'POST' && url.pathname === '/explain') {
    if (typeof body?.resume_text !== 'string' || !uuid.test(body?.listing_id ?? '')) return [400, { error: 'resume_text and listing_id required' }];
    const out = await explain(body.resume_text, body.listing_id);
    return out ? [200, out] : [404, { error: 'listing not indexed' }];
  }
  return [404, { error: 'not found' }];
}

http
  .createServer(async (req, res) => {
    const send = (s, b) => {
      res.writeHead(s, { 'content-type': 'application/json' });
      res.end(JSON.stringify(b));
    };
    try {
      let raw = '';
      for await (const c of req) {
        raw += c;
        if (raw.length > 2_000_000) return send(413, { error: 'too large' });
      }
      const [s, b] = await route(req, new URL(req.url, 'http://x'), raw ? JSON.parse(raw) : undefined);
      send(s, b);
    } catch (e) {
      send(e instanceof SyntaxError ? 400 : 500, { error: e instanceof SyntaxError ? 'bad json' : 'internal' });
      if (!(e instanceof SyntaxError)) console.error(e);
    }
  })
  .listen(PORT, () => console.log(`ai service on ${PORT}`));
