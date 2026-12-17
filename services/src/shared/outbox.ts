import { Pool, PoolClient } from 'pg';
import { randomUUID } from 'crypto';
import { getProducer } from './kafka';
import { validate } from './events';
import { sleep } from './db';

export async function enqueue(c: PoolClient, topic: string, key: string, payload: unknown, id = randomUUID()): Promise<void> {
  validate(topic, payload);
  await c.query('INSERT INTO outbox (id, topic, key, type, payload) VALUES ($1, $2, $3, $2, $4)', [id, topic, key, JSON.stringify(payload)]);
}

export class OutboxRelay {
  private running = true;
  published = 0;

  constructor(private service: string, private pool: Pool, private batch = 200) {}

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
        console.error(`[${this.service}] outbox relay:`, (e as Error).message);
        await sleep(1000);
      }
      if (n === 0) await sleep(100);
    }
  }

  private async drain(producer: Awaited<ReturnType<typeof getProducer>>): Promise<number> {
    const c = await this.pool.connect();
    try {
      await c.query('BEGIN');
      const { rows } = await c.query(
        'SELECT seq, id, topic, key, type, payload, created_at FROM outbox WHERE sent_at IS NULL ORDER BY seq LIMIT $1 FOR UPDATE SKIP LOCKED',
        [this.batch],
      );
      if (rows.length === 0) {
        await c.query('COMMIT');
        return 0;
      }
      const byTopic = new Map<string, any[]>();
      for (const r of rows) {
        const value = JSON.stringify({ id: r.id, type: r.type, occurred_at: r.created_at.toISOString(), payload: r.payload });
        const list = byTopic.get(r.topic) ?? [];
        list.push({ key: r.key, value, headers: { 'event-id': r.id } });
        byTopic.set(r.topic, list);
      }
      await producer.sendBatch({
        acks: -1,
        topicMessages: [...byTopic].map(([topic, messages]) => ({ topic, messages })),
      });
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
