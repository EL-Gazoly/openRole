import { Kafka, logLevel, Producer } from 'kafkajs';
import { randomUUID } from 'crypto';
import { KAFKA_BROKERS } from './config';
import { Envelope, validate } from './events';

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
