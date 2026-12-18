import { randomUUID } from 'crypto';
import { makePool, tx } from '../shared/db';
import { OutboxRelay, enqueue } from '../shared/outbox';
import { serveHttp, HttpError, uuidRe } from '../shared/http';
import { loadService, serveGrpc } from '../shared/grpc';
import { preflight } from '../shared/lifecycle';
import { log } from '../shared/obs';

const pool = makePool('listings_db');
const relay = new OutboxRelay('listings', pool);

async function main() {
  await preflight();
  const Svc = loadService('listings.proto', 'openrole.listings', 'Listings');
  await serveGrpc(5101, Svc, {
    GetListing: async (call: any, cb: any) => {
      const id = call.request.listing_id;
      if (!uuidRe.test(id)) return cb({ code: 3, message: 'bad id' });
      const { rows } = await pool.query('SELECT id, employer_id, employer_email, title, status FROM listings WHERE id = $1', [id]);
      if (!rows[0]) return cb({ code: 5, message: 'listing not found' });
      cb(null, rows[0]);
    },
  });

  serveHttp(4101, [
    ['GET', /^\/health$/, async () => ({ status: 200, body: { ok: true, relayPublished: relay.published } })],
    [
      'POST',
      /^\/listings$/,
      async ({ body }) => {
        const b = body ?? {};
        for (const k of ['employer_id', 'employer_email', 'title', 'description', 'category', 'country'])
          if (!b[k]) throw new HttpError(400, `${k} required`);
        if (!uuidRe.test(b.employer_id)) throw new HttpError(400, 'employer_id must be a uuid');
        const id = randomUUID();
        await pool.query(
          'INSERT INTO listings (id, employer_id, employer_email, title, description, category, country, city, seniority) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)',
          [id, b.employer_id, b.employer_email, b.title, b.description, b.category, b.country, b.city ?? null, b.seniority ?? 'mid'],
        );
        return { status: 201, body: { id, status: 'draft' } };
      },
    ],
    [
      'POST',
      /^\/listings\/([^/]+)\/publish$/,
      async ({ params }) => {
        const id = params[0];
        if (!uuidRe.test(id)) throw new HttpError(400, 'bad id');
        const out = await tx(pool, async (c) => {
          const { rows } = await c.query(
            "UPDATE listings SET status = 'published', published_at = now() WHERE id = $1 AND status = 'draft' RETURNING *",
            [id],
          );
          if (!rows[0]) return null;
          const l = rows[0];
          await enqueue(c, 'listing.published', l.id, {
            listing_id: l.id,
            employer_id: l.employer_id,
            employer_email: l.employer_email,
            title: l.title,
            description: l.description,
            country: l.country,
            city: l.city,
            seniority: l.seniority,
            category: l.category,
            published_at: l.published_at.toISOString(),
          });
          return l;
        });
        if (!out) throw new HttpError(409, 'listing missing or not a draft');
        return { status: 200, body: { id, status: 'published' } };
      },
    ],
    [
      'GET',
      /^\/listings\/([^/]+)$/,
      async ({ params }) => {
        if (!uuidRe.test(params[0])) throw new HttpError(400, 'bad id');
        const { rows } = await pool.query('SELECT * FROM listings WHERE id = $1', [params[0]]);
        if (!rows[0]) throw new HttpError(404, 'not found');
        return { status: 200, body: rows[0] };
      },
    ],
  ]);
  relay.start();
  log.info('listings up', { ports: 'http 4101, grpc 5101' });
}

main().catch((e) => {
  log.error('fatal', e, { where: 'startup' });
  process.exit(1);
});
