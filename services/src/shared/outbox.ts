import { Pool, PoolClient } from 'pg';
import { randomUUID } from 'crypto';
import { getProducer } from './kafka';
import { validate } from './events';
import { sleep } from './db';
import { SpanKind, Span, context, trace } from '@opentelemetry/api';
import { currentTraceparent, contextFromTraceparent, injectHeaders, gauge, log } from './obs';

export async function enqueue(c: PoolClient, topic: string, key: string, payload: unknown, id = randomUUID()): Promise<void> {
  validate(topic, payload);
  await c.query('INSERT INTO outbox (id, topic, key, type, payload, traceparent) VALUES ($1, $2, $3, $2, $4, $5)', [id, topic, key, JSON.stringify(payload), currentTraceparent()]);
}

const POLL_MS = Number(process.env.OUTBOX_POLL_MS ?? 100);

export class OutboxRelay {
  private running = true;
  published = 0;

  constructor(private service: string, private pool: Pool, private batch = 200) {
    gauge('outbox_pending', 'Outbox rows not yet published', [], async (g) => {
      const { rows } = await pool.query('SELECT count(*)::int AS n FROM outbox WHERE sent_at IS NULL');
      g.set(rows[0].n);
    });
    gauge('outbox_oldest_age_seconds', 'Age of the oldest unpublished outbox row', [], async (g) => {
      const { rows } = await pool.query('SELECT coalesce(extract(epoch FROM now() - min(created_at)), 0)::float AS age FROM outbox WHERE sent_at IS NULL');
      g.set(rows[0].age);
    });
  }

  start(): void {
    void this.loop();
  }

  stop(): void {
    this.running = false;
  }

  private async loop(): Promise<void> {
    const producer = await getProducer(`${this.service}-relay`);
    while (this.running) {
      let n = 0;
      try {
        n = await this.drain(producer);
      } catch (e) {
        log.error('outbox relay failed', e, { where: 'outbox' });
        await sleep(1000);
      }
      if (n === 0) await sleep(POLL_MS);
    }
  }

  private async drain(producer: Awaited<ReturnType<typeof getProducer>>): Promise<number> {
    const c = await this.pool.connect();
    try {
      await c.query('BEGIN');
      const { rows } = await c.query(
        'SELECT seq, id, topic, key, type, payload, created_at, traceparent FROM outbox WHERE sent_at IS NULL ORDER BY seq LIMIT $1 FOR UPDATE SKIP LOCKED',
        [this.batch],
      );
      if (rows.length === 0) {
        await c.query('COMMIT');
        return 0;
      }
      const byTopic = new Map<string, any[]>();
      const spans: Span[] = [];
      for (const r of rows) {
        const value = JSON.stringify({ id: r.id, type: r.type, occurred_at: r.created_at.toISOString(), payload: r.payload });
        const list = byTopic.get(r.topic) ?? [];
        const headers: Record<string, string> = { 'event-id': r.id };
        if (r.traceparent) {
          const span = trace.getTracer('openrole').startSpan(`${r.topic} publish`, { kind: SpanKind.PRODUCER, attributes: { 'messaging.destination.name': r.topic } }, contextFromTraceparent(r.traceparent));
          spans.push(span);
          context.with(trace.setSpan(contextFromTraceparent(r.traceparent), span), () => injectHeaders(headers));
        }
        list.push({ key: r.key, value, headers });
        byTopic.set(r.topic, list);
      }
      try {
        await producer.sendBatch({
          acks: -1,
          topicMessages: [...byTopic].map(([topic, messages]) => ({ topic, messages })),
        });
      } finally {
        for (const sp of spans) sp.end();
      }
      await c.query('UPDATE outbox SET sent_at = now() WHERE seq = ANY($1)', [rows.map((r) => r.seq)]);
      await c.query('COMMIT');
      this.published += rows.length;
      return rows.length;
    } catch (e) {
      await c.query('ROLLBACK').catch(() => {});
      throw e;
    } finally {
      c.release();
    }
  }
}
