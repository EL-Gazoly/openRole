import { Kafka, logLevel, Producer } from 'kafkajs';
import { randomUUID } from 'crypto';
import { KAFKA_BROKERS } from './config';
import { Envelope, validate } from './events';

// kafkajs 2.2.4 re-arms a 1 ms timer on every idle connection (scheduleCheckPendingRequests computes a negative delay when
// nothing is throttled). One idle producer costs about 860 wakeups a second and 30 millicores. Skip the timer when there is
// nothing to wait for; the next request checks the queue itself. Measured in docs/failures/phase-9-idle-cpu-kafkajs-timer.md.
if (process.env.KAFKAJS_IDLE_FIX !== '0' && require('kafkajs/package.json').version === '2.2.4') {
  const RequestQueue = require('kafkajs/src/network/requestQueue');
  const original = RequestQueue.prototype.scheduleCheckPendingRequests;
  RequestQueue.prototype.scheduleCheckPendingRequests = function (this: { pending: unknown[]; throttledUntil: number }) {
    if (this.pending.length === 0 && this.throttledUntil <= Date.now()) return;
    return original.call(this);
  };
}

export function makeKafka(clientId: string): Kafka {
  return new Kafka({ clientId, brokers: KAFKA_BROKERS, logLevel: logLevel.ERROR, retry: { retries: 8 } });
}

const producers = new Map<string, Promise<Producer>>();

export function getProducer(clientId: string): Promise<Producer> {
  let p = producers.get(clientId);
  if (!p) {
    const prod = makeKafka(clientId).producer({ idempotent: true, maxInFlightRequests: 1 });
    p = prod.connect().then(() => prod);
    producers.set(clientId, p);
  }
  return p;
}

export function envelope(type: string, payload: unknown, id = randomUUID()): Envelope {
  validate(type, payload);
  return { id, type, occurred_at: new Date().toISOString(), payload };
}
