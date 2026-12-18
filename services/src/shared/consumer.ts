import { Pool, PoolClient } from 'pg';
import { Message } from 'kafkajs';
import { makeKafka, getProducer, envelope } from './kafka';
import { Envelope, validate, topics } from './events';
import { RETRY_DELAYS_MS, FAULTS } from './config';
import { tx, sleep } from './db';
import { state, onShutdown } from './lifecycle';
import { SpanKind } from '@opentelemetry/api';
import { consumerMessages, consumerDuration, observe, log, injectHeaders, contextFromTraceparent, withSpan, headerValue } from './obs';

export interface Ctx {
  client: PoolClient;
  event: Envelope;
  attempt: number;
}

export interface ConsumerOpts {
  service: string;
  group: string;
  topic: string;
  pool: Pool;
  handler: (ctx: Ctx) => Promise<void>;
  concurrency?: number;
}

export const stats = { processed: 0, duplicates: 0, retried: 0, deadLettered: 0 };

const POST_COMMIT_SLEEP_MS = FAULTS ? Number(process.env.POST_COMMIT_SLEEP_MS ?? 0) : 0;

export const retryTopic = (group: string, n: number) => `${group}.retry.${n}`;
export const dlqTopic = (group: string) => `${group}.dlq`;

export async function runConsumer(o: ConsumerOpts): Promise<() => Promise<void>> {
  const kafka = makeKafka(`${o.service}-${o.group}`);
  const producer = await getProducer(`${o.service}-${o.group}-prod`);
  const retryEnabled = topics[o.topic]?.retry !== false;
  const delays = RETRY_DELAYS_MS;

  const send = (topic: string, key: string | null, value: string, headers: Record<string, string>) =>
    producer.send({ topic, acks: -1, messages: [{ key, value, headers }] });

  const fail = async (m: Message, raw: string, attempt: number, err: Error, firstFailedAt: string) => {
    const base = {
      'first-failed-at': firstFailedAt,
      error: err.message.slice(0, 500),
      'original-topic': o.topic,
    };
    if (retryEnabled && attempt < delays.length && !(err as any).fatal) {
      stats.retried++;
      consumerMessages.inc({ group: o.group, outcome: 'retried' });
      const next = attempt + 1;
      await send(retryTopic(o.group, next), m.key?.toString() ?? null, raw, injectHeaders({
        ...base,
        attempt: String(next),
        'not-before': String(Date.now() + delays[attempt]),
      }));
      return;
    }
    if (!retryEnabled) return;
    stats.deadLettered++;
    consumerMessages.inc({ group: o.group, outcome: 'dead_lettered' });
    log.error('message dead-lettered', err, { where: 'consumer', group: o.group, attempts: attempt + 1 });
    await send(dlqTopic(o.group), m.key?.toString() ?? null, raw, injectHeaders({ ...base, attempts: String(attempt + 1), group: o.group }));
    let appId: string | undefined;
    try {
      appId = JSON.parse(raw).payload?.application_id;
    } catch {}
    if (appId && /^[0-9a-f-]{36}$/i.test(appId)) {
      const ev = envelope('saga.step.failed', {
        application_id: appId,
        step: o.group,
        error: err.message.slice(0, 300),
        attempts: attempt + 1,
        first_failed_at: firstFailedAt,
      });
      await send('saga.step.failed', appId, JSON.stringify(ev), injectHeaders({ 'event-id': ev.id }));
    }
  };

  const handle = (m: Message, attempt: number) =>
    withSpan(`${o.topic} process`, SpanKind.CONSUMER, contextFromTraceparent(headerValue(m.headers, 'traceparent')), { 'messaging.system': 'kafka', 'messaging.destination.name': o.topic, 'messaging.consumer.group': o.group, attempt }, async () => {
      const started = process.hrtime.bigint();
      try {
        await handleMessage(m, attempt);
      } finally {
        observe(consumerDuration, { group: o.group }, started);
      }
    });

  const handleMessage = async (m: Message, attempt: number) => {
    const raw = m.value!.toString();
    const hdr = (k: string) => m.headers?.[k]?.toString();
    const firstFailedAt = hdr('first-failed-at') ?? new Date().toISOString();
    let event: Envelope;
    try {
      event = JSON.parse(raw);
      validate(event.type, event.payload);
    } catch (e) {
      (e as any).fatal = true;
      await fail(m, raw, attempt, e as Error, firstFailedAt);
      return;
    }
    try {
      await tx(o.pool, async (client) => {
        const r = await client.query('INSERT INTO inbox (consumer_group, event_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [o.group, event.id]);
        if (r.rowCount === 0) {
          stats.duplicates++;
          consumerMessages.inc({ group: o.group, outcome: 'duplicate' });
          return;
        }
        await o.handler({ client, event, attempt });
        stats.processed++;
        consumerMessages.inc({ group: o.group, outcome: 'processed' });
      });
    } catch (e) {
      await fail(m, raw, attempt, e as Error, firstFailedAt);
      return;
    }
    if (POST_COMMIT_SLEEP_MS) await sleep(POST_COMMIT_SLEEP_MS);
  };

  const main = kafka.consumer({ groupId: o.group, sessionTimeout: 15000, heartbeatInterval: 3000 });
  main.on(main.events.CRASH, (e) => {
    if (!e.payload.restart) state.kafkaCrashed = true;
  });
  await main.connect();
  await main.subscribe({ topic: o.topic, fromBeginning: true });
  await main.run({
    partitionsConsumedConcurrently: o.concurrency ?? 3,
    eachMessage: async ({ message }) => handle(message, 0),
  });

  let retry: ReturnType<typeof kafka.consumer> | undefined;
  if (retryEnabled) {
    retry = kafka.consumer({ groupId: `${o.group}.retry`, sessionTimeout: 15000, heartbeatInterval: 3000 });
    await retry.connect();
    for (let n = 1; n <= delays.length; n++) await retry.subscribe({ topic: retryTopic(o.group, n), fromBeginning: true });
    await retry.run({
      partitionsConsumedConcurrently: 3,
      eachMessage: async ({ message, heartbeat }) => {
        const wait = Number(message.headers?.['not-before']?.toString() ?? 0) - Date.now();
        if (wait > 0) {
          let left = wait;
          while (left > 0) {
            await sleep(Math.min(left, 2000));
            left -= 2000;
            await heartbeat();
          }
        }
        await handle(message, Number(message.headers?.attempt?.toString() ?? 1));
      },
    });
  }
  const stop = async () => {
    await main.disconnect();
    await retry?.disconnect();
  };
  onShutdown(stop);
  return stop;
}
