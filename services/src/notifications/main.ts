import { randomUUID } from 'crypto';
import { PoolClient } from 'pg';
import { makePool } from '../shared/db';
import { OutboxRelay, enqueue } from '../shared/outbox';
import { runConsumer, stats } from '../shared/consumer';
import { serveHttp, HttpError } from '../shared/http';
import { FAULTS } from '../shared/config';
import { preflight } from '../shared/lifecycle';
import { log } from '../shared/obs';

const pool = makePool('notifications_db', 20);
const relay = new OutboxRelay('notifications', pool);

// the emails table is the provider stand-in; dedupe_key makes a repeat send a no-op
async function sendEmail(c: PoolClient, dedupeKey: string, to: string, kind: string, subject: string): Promise<void> {
  if (FAULTS && to.includes('bounce')) throw new Error(`mailbox ${to} rejected`);
  await c.query('INSERT INTO emails (dedupe_key, to_email, kind, subject) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING', [dedupeKey, to, kind, subject]);
}

async function main() {
  await preflight();
  await runConsumer({
    service: 'notifications',
    group: 'notifications-alerts',
    topic: 'listing.published',
    pool,
    handler: async ({ client, event }) => {
      const p = event.payload;
      const { rows } = await client.query(
        `SELECT id, email FROM job_alerts
         WHERE (country IS NULL OR country = $1) AND (category IS NULL OR category = $2)
           AND (query IS NULL OR $3 ILIKE '%' || query || '%')`,
        [p.country, p.category, p.title],
      );
      for (const a of rows) await sendEmail(client, `alert:${a.id}:${p.listing_id}`, a.email, 'job_alert', `New job: ${p.title}`);
    },
  });

  await runConsumer({
    service: 'notifications',
    group: 'notifications-employer',
    topic: 'employer.notify',
    pool,
    handler: async ({ client, event }) => {
      const p = event.payload;
      await sendEmail(client, `employer:${p.application_id}`, p.employer_email, 'new_application', `New application for ${p.listing_title}`);
      await enqueue(client, 'notification.sent', p.application_id, { application_id: p.application_id, kind: 'employer' });
    },
  });

  await runConsumer({
    service: 'notifications',
    group: 'notifications-applicant',
    topic: 'application.compensated',
    pool,
    handler: async ({ client, event }) => {
      const p = event.payload;
      await sendEmail(client, `compensated:${p.application_id}`, p.applicant_email, 'application_failed', 'We could not process your application, please try again');
    },
  });

  serveHttp(4106, [
    ['GET', /^\/stats$/, async () => ({ status: 200, body: { ...stats, relayPublished: relay.published } })],
    [
      'POST',
      /^\/alerts$/,
      async ({ body }) => {
        if (!body?.email) throw new HttpError(400, 'email required');
        const id = randomUUID();
        await pool.query('INSERT INTO job_alerts (id, email, query, country, category) VALUES ($1,$2,$3,$4,$5)', [
          id, body.email, body.query ?? null, body.country ?? null, body.category ?? null,
        ]);
        return { status: 201, body: { id } };
      },
    ],
  ]);
  relay.start();
  log.info('notifications up', { ports: 'http 4106' });
}

main().catch((e) => {
  log.error('fatal', e, { where: 'startup' });
  process.exit(1);
});
