import { randomUUID, createHash } from 'crypto';
import { PoolClient } from 'pg';
import { makePool, tx, sleep } from '../shared/db';
import { OutboxRelay, enqueue } from '../shared/outbox';
import { runConsumer, stats } from '../shared/consumer';
import { serveHttp, HttpError, uuidRe } from '../shared/http';
import { loadService, grpcClient, callUnary } from '../shared/grpc';
import { preflight } from '../shared/lifecycle';
import { log as logger, gauge, counter, histogram, setSpanAttr } from '../shared/obs';

const pool = makePool('applications_db', 30);
const relay = new OutboxRelay('applications', pool);
const compensations = counter('saga_compensations_total', 'Applications moved to failed by compensation');
const completion = histogram('saga_completion_seconds', 'Seconds from application creation to submitted', [], [0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60]);
gauge('saga_applications', 'Applications created in the last hour by status', ['status'], async (g) => {
  const { rows } = await pool.query("SELECT status, count(*)::int AS n FROM applications WHERE created_at > now() - interval '1 hour' GROUP BY status");
  g.reset();
  for (const s of ['pending', 'scored', 'submitted', 'failed']) g.set({ status: s }, 0);
  for (const r of rows) g.set({ status: r.status }, r.n);
});
const STEP_DEADLINE_MS = Number(process.env.SAGA_STEP_DEADLINE_MS ?? 15000);

const listings = grpcClient(loadService('listings.proto', 'openrole.listings', 'Listings'), process.env.LISTINGS_ADDR ?? 'localhost:5101');
const ingestion = grpcClient(loadService('ingestion.proto', 'openrole.ingestion', 'Ingestion'), process.env.INGESTION_ADDR ?? 'localhost:5105');

const log = (c: PoolClient, id: string, step: string, detail?: string) =>
  c.query('INSERT INTO saga_log (application_id, step, detail) VALUES ($1,$2,$3)', [id, step, detail ?? null]);

async function compensate(c: PoolClient, applicationId: string, reason: string): Promise<boolean> {
  const { rows } = await c.query(
    "UPDATE applications SET status = 'failed', step_deadline = NULL WHERE id = $1 AND status IN ('pending', 'scored') RETURNING *",
    [applicationId],
  );
  const a = rows[0];
  if (!a) return false;
  compensations.inc();
  // frees the duplicate guard so the applicant can apply again
  await c.query('DELETE FROM application_keys WHERE application_id = $1', [applicationId]);
  await log(c, applicationId, 'compensated', reason);
  await enqueue(c, 'application.compensated', applicationId, {
    application_id: applicationId,
    listing_id: a.listing_id,
    applicant_id: a.applicant_id,
    applicant_email: a.applicant_email,
    resume_id: a.resume_id,
    reason,
  });
  return true;
}

async function apply(body: any, key: string) {
  const hash = createHash('sha256').update(JSON.stringify([body.applicant_id, body.listing_id, body.resume_id, body.cover_note ?? null])).digest('hex');

  const replay = async (c: { query: PoolClient['query'] }) => {
    const { rows } = await c.query('SELECT request_hash, application_id FROM idempotency_keys WHERE applicant_id = $1 AND idempotency_key = $2', [body.applicant_id, key]);
    if (!rows[0]) return null;
    if (rows[0].request_hash !== hash) throw new HttpError(422, 'idempotency key reused with a different request');
    const a = await c.query('SELECT id, status FROM applications WHERE id = $1', [rows[0].application_id]);
    return { status: 200, body: { application_id: a.rows[0].id, status: a.rows[0].status, replayed: true } };
  };

  const early = await replay(pool);
  if (early) return early;

  let listing: any;
  try {
    listing = await callUnary(listings, 'GetListing', { listing_id: body.listing_id });
  } catch (e: any) {
    if (e.code === 5) throw new HttpError(404, 'listing not found');
    throw new HttpError(503, 'listings service unavailable');
  }
  if (listing.status !== 'published') throw new HttpError(409, 'listing is not open');
  let resume: any;
  try {
    resume = await callUnary(ingestion, 'GetResume', { resume_id: body.resume_id });
  } catch (e: any) {
    if (e.code === 5) throw new HttpError(404, 'resume not found');
    throw new HttpError(503, 'ingestion service unavailable');
  }
  if (resume.applicant_id !== body.applicant_id) throw new HttpError(403, 'resume belongs to someone else');

  return tx(pool, async (c) => {
    const ins = await c.query(
      'INSERT INTO idempotency_keys (applicant_id, idempotency_key, request_hash) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING',
      [body.applicant_id, key, hash],
    );
    if (ins.rowCount === 0) {
      const r = await replay(c);
      if (r) return r;
    }
    const id = randomUUID();
    setSpanAttr('application.id', id);
    const guard = await c.query(
      'INSERT INTO application_keys (listing_id, applicant_id, idempotency_key, application_id) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING',
      [body.listing_id, body.applicant_id, key, id],
    );
    if (guard.rowCount === 0) {
      const ex = await c.query('SELECT application_id FROM application_keys WHERE listing_id = $1 AND applicant_id = $2', [body.listing_id, body.applicant_id]);
      throw new HttpError(409, 'already applied to this listing', { application_id: ex.rows[0]?.application_id });
    }
    await c.query(
      `INSERT INTO applications (id, listing_id, applicant_id, applicant_email, employer_email, listing_title, resume_id, cover_note, idempotency_key, step_deadline)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9, now() + $10 * interval '1 millisecond')`,
      [id, body.listing_id, body.applicant_id, body.applicant_email, listing.employer_email, listing.title, body.resume_id, body.cover_note ?? null, key, STEP_DEADLINE_MS],
    );
    await c.query('UPDATE idempotency_keys SET application_id = $3 WHERE applicant_id = $1 AND idempotency_key = $2', [body.applicant_id, key, id]);
    await log(c, id, 'created');
    await enqueue(c, 'application.submitted', id, {
      application_id: id, listing_id: body.listing_id, applicant_id: body.applicant_id, resume_id: body.resume_id,
    });
    return { status: 202, body: { application_id: id, status: 'pending' } };
  });
}

async function main() {
  await preflight();
  await runConsumer({
    service: 'applications',
    group: 'applications-saga',
    topic: 'application.scored',
    pool,
    handler: async ({ client, event }) => {
      const p = event.payload;
      const { rows } = await client.query(
        "UPDATE applications SET status = 'scored', score = $2, step_deadline = now() + $3 * interval '1 millisecond' WHERE id = $1 AND status = 'pending' RETURNING employer_email, listing_title",
        [p.application_id, p.score, STEP_DEADLINE_MS],
      );
      if (!rows[0]) return;
      await log(client, p.application_id, 'scored', String(p.score));
      await enqueue(client, 'employer.notify', p.application_id, {
        application_id: p.application_id,
        employer_email: rows[0].employer_email,
        listing_title: rows[0].listing_title,
        score: p.score,
      });
    },
  });

  await runConsumer({
    service: 'applications',
    group: 'applications-complete',
    topic: 'notification.sent',
    pool,
    handler: async ({ client, event }) => {
      const id = event.payload.application_id;
      const r = await client.query("UPDATE applications SET status = 'submitted', step_deadline = NULL WHERE id = $1 AND status = 'scored' RETURNING extract(epoch FROM now() - created_at)::float AS secs", [id]);
      if (r.rowCount) {
        completion.observe(r.rows[0].secs);
        await log(client, id, 'completed');
      }
    },
  });

  await runConsumer({
    service: 'applications',
    group: 'applications-compensator',
    topic: 'saga.step.failed',
    pool,
    handler: async ({ client, event }) => {
      const p = event.payload;
      await log(client, p.application_id, 'step_failed', JSON.stringify({ step: p.step, error: p.error, attempts: p.attempts, first_failed_at: p.first_failed_at }));
      await compensate(client, p.application_id, `step ${p.step} failed after ${p.attempts} attempts`);
    },
  });

  void (async () => {
    for (;;) {
      try {
        await tx(pool, async (c) => {
          const { rows } = await c.query(
            "SELECT id FROM applications WHERE status IN ('pending', 'scored') AND step_deadline < now() ORDER BY step_deadline LIMIT 50 FOR UPDATE SKIP LOCKED",
          );
          for (const r of rows) {
            await log(c, r.id, 'step_timeout');
            await compensate(c, r.id, 'step deadline exceeded');
          }
        });
      } catch (e) {
        logger.error('watchdog failed', e, { where: 'watchdog' });
      }
      await sleep(1000);
    }
  })();

  serveHttp(4103, [
    ['GET', /^\/stats$/, async () => ({ status: 200, body: { ...stats, relayPublished: relay.published } })],
    [
      'POST',
      /^\/applications$/,
      async ({ body, headers }) => {
        const key = headers['idempotency-key'];
        if (typeof key !== 'string' || key.length < 8 || key.length > 100) throw new HttpError(400, 'Idempotency-Key header required (8 to 100 chars)');
        const b = body ?? {};
        for (const k of ['applicant_id', 'listing_id', 'resume_id'])
          if (!uuidRe.test(b[k] ?? '')) throw new HttpError(400, `${k} must be a uuid`);
        if (!b.applicant_email) throw new HttpError(400, 'applicant_email required');
        return apply(b, key);
      },
    ],
    [
      'GET',
      /^\/applications\/([^/]+)$/,
      async ({ params }) => {
        if (!uuidRe.test(params[0])) throw new HttpError(400, 'bad id');
        const a = await pool.query('SELECT id, listing_id, applicant_id, status, score FROM applications WHERE id = $1', [params[0]]);
        if (!a.rows[0]) throw new HttpError(404, 'not found');
        const l = await pool.query('SELECT step, detail, at FROM saga_log WHERE application_id = $1 ORDER BY id', [params[0]]);
        return { status: 200, body: { ...a.rows[0], saga: l.rows } };
      },
    ],
  ]);
  relay.start();
  logger.info('applications up', { ports: 'http 4103' });
}

main().catch((e) => {
  logger.error('fatal', e, { where: 'startup' });
  process.exit(1);
});
