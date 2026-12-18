import { makePool } from '../shared/db';
import { OutboxRelay, enqueue } from '../shared/outbox';
import { runConsumer, stats } from '../shared/consumer';
import { serveHttp } from '../shared/http';
import { loadService, serveGrpc } from '../shared/grpc';
import { embed, cosine } from '../shared/embed';
import { preflight } from '../shared/lifecycle';
import { log } from '../shared/obs';

const pool = makePool('matching_db', 20);
const relay = new OutboxRelay('matching', pool);

async function main() {
  await preflight();
  await runConsumer({
    service: 'matching',
    group: 'matching-listing-vectors',
    topic: 'listing.published',
    pool,
    handler: async ({ client, event }) => {
      const p = event.payload;
      const vec = embed(`${p.title} ${p.title} ${p.category} ${p.description}`);
      await client.query('INSERT INTO listing_vectors (listing_id, vec) VALUES ($1, $2) ON CONFLICT (listing_id) DO UPDATE SET vec = EXCLUDED.vec', [p.listing_id, vec]);
    },
  });

  await runConsumer({
    service: 'matching',
    group: 'matching-embed',
    topic: 'resume.parsed',
    pool,
    handler: async ({ client, event }) => {
      const p = event.payload;
      await client.query(
        'INSERT INTO resume_vectors (resume_id, applicant_id, vec) VALUES ($1, $2, $3) ON CONFLICT (resume_id) DO NOTHING',
        [p.resume_id, p.applicant_id, embed(p.text)],
      );
      await enqueue(client, 'resume.embedded', p.application_id, {
        application_id: p.application_id,
        listing_id: p.listing_id,
        applicant_id: p.applicant_id,
        resume_id: p.resume_id,
      });
    },
  });

  await runConsumer({
    service: 'matching',
    group: 'matching-score',
    topic: 'resume.embedded',
    pool,
    handler: async ({ client, event }) => {
      const p = event.payload;
      // serialises with the cleanup handler so a late score cannot land after the compensation that should remove it
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [p.application_id]);
      const gone = await client.query('SELECT 1 FROM compensated_applications WHERE application_id = $1', [p.application_id]);
      if (gone.rowCount) return;
      const r = await client.query('SELECT vec FROM resume_vectors WHERE resume_id = $1', [p.resume_id]);
      const l = await client.query('SELECT vec FROM listing_vectors WHERE listing_id = $1', [p.listing_id]);
      if (!r.rows[0]) throw new Error('resume vector missing');
      if (!l.rows[0]) throw new Error('listing vector missing');
      const score = cosine(r.rows[0].vec, l.rows[0].vec);
      await client.query('INSERT INTO application_scores (application_id, listing_id, score) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING', [p.application_id, p.listing_id, score]);
      await enqueue(client, 'application.scored', p.application_id, {
        application_id: p.application_id,
        listing_id: p.listing_id,
        applicant_id: p.applicant_id,
        score,
      });
    },
  });

  await runConsumer({
    service: 'matching',
    group: 'matching-cleanup',
    topic: 'application.compensated',
    pool,
    handler: async ({ client, event }) => {
      const id = event.payload.application_id;
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [id]);
      await client.query('INSERT INTO compensated_applications (application_id) VALUES ($1) ON CONFLICT DO NOTHING', [id]);
      await client.query('DELETE FROM application_scores WHERE application_id = $1', [id]);
    },
  });

  const Svc = loadService('matching.proto', 'openrole.matching', 'Matching');
  await serveGrpc(5104, Svc, {
    ScoreListings: async (call: any, cb: any) => {
      try {
        const { applicant_id, listing_ids } = call.request;
        const r = await pool.query('SELECT vec FROM resume_vectors WHERE applicant_id = $1 ORDER BY created_at DESC LIMIT 1', [applicant_id]);
        if (!r.rows[0]) return cb(null, { scores: [], has_profile: false });
        const l = await pool.query('SELECT listing_id, vec FROM listing_vectors WHERE listing_id = ANY($1::uuid[])', [listing_ids]);
        cb(null, {
          has_profile: true,
          scores: l.rows.map((x) => ({ listing_id: x.listing_id, score: cosine(r.rows[0].vec, x.vec) })),
        });
      } catch (e) {
        cb({ code: 13, message: (e as Error).message });
      }
    },
  });

  serveHttp(4104, [['GET', /^\/stats$/, async () => ({ status: 200, body: { ...stats, relayPublished: relay.published } })]]);
  relay.start();
  log.info('matching up', { ports: 'http 4104, grpc 5104' });
}

main().catch((e) => {
  log.error('fatal', e, { where: 'startup' });
  process.exit(1);
});
