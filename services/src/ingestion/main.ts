import { randomUUID } from 'crypto';
import { makePool } from '../shared/db';
import { OutboxRelay, enqueue } from '../shared/outbox';
import { runConsumer, stats } from '../shared/consumer';
import { serveHttp, HttpError, uuidRe } from '../shared/http';
import { loadService, serveGrpc } from '../shared/grpc';
import { FAULTS } from '../shared/config';
import { preflight } from '../shared/lifecycle';
import { log } from '../shared/obs';

const pool = makePool('ingestion_db', 20);
const relay = new OutboxRelay('ingestion', pool);

async function main() {
  await preflight();
  await runConsumer({
    service: 'ingestion',
    group: 'ingestion-parser',
    topic: 'application.submitted',
    pool,
    handler: async ({ client, event, attempt }) => {
      const p = event.payload;
      const { rows } = await client.query('SELECT content FROM resumes WHERE id = $1 FOR UPDATE', [p.resume_id]);
      if (!rows[0]) throw new Error(`resume ${p.resume_id} not found`);
      const raw: string = rows[0].content.toString('utf8');
      if (FAULTS && raw.includes('[[poison]]')) throw new Error('unparseable resume');
      if (FAULTS && raw.includes('[[flaky]]') && attempt < 2) throw new Error('transient parser failure');
      const text = raw.replace(/\s+/g, ' ').trim().slice(0, 20000);
      await client.query("UPDATE resumes SET parse_status = 'parsed', parsed_text = $2 WHERE id = $1", [p.resume_id, text]);
      await enqueue(client, 'resume.parsed', p.application_id, {
        application_id: p.application_id,
        listing_id: p.listing_id,
        applicant_id: p.applicant_id,
        resume_id: p.resume_id,
        text,
      });
    },
  });

  const Svc = loadService('ingestion.proto', 'openrole.ingestion', 'Ingestion');
  await serveGrpc(5105, Svc, {
    GetResume: async (call: any, cb: any) => {
      const id = call.request.resume_id;
      if (!uuidRe.test(id)) return cb({ code: 3, message: 'bad id' });
      const { rows } = await pool.query('SELECT id, applicant_id, filename, parse_status FROM resumes WHERE id = $1', [id]);
      if (!rows[0]) return cb({ code: 5, message: 'resume not found' });
      cb(null, rows[0]);
    },
  });

  serveHttp(4105, [
    ['GET', /^\/stats$/, async () => ({ status: 200, body: { ...stats, relayPublished: relay.published } })],
    [
      'POST',
      /^\/resumes$/,
      async ({ body }) => {
        if (!body?.applicant_id || !uuidRe.test(body.applicant_id) || !body.filename || typeof body.content !== 'string')
          throw new HttpError(400, 'applicant_id, filename and content required');
        const id = randomUUID();
        await pool.query('INSERT INTO resumes (id, applicant_id, filename, content) VALUES ($1,$2,$3,$4)', [
          id, body.applicant_id, body.filename, Buffer.from(body.content, 'utf8'),
        ]);
        return { status: 201, body: { resume_id: id, parse_status: 'pending' } };
      },
    ],
  ]);
  relay.start();
  log.info('ingestion up', { ports: 'http 4105, grpc 5105' });
}

main().catch((e) => {
  log.error('fatal', e, { where: 'startup' });
  process.exit(1);
});
