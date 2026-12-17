import Ajv from 'ajv';
import addFormats from 'ajv-formats';
import schemas from '../../contracts/events/events.json';
import topicMap from '../../contracts/topics.json';

export interface Envelope<T = any> {
  id: string;
  type: string;
  occurred_at: string;
  payload: T;
}

export const topics = topicMap as Record<string, { partitions: number; groups: string[]; retry?: boolean }>;

const ajv = new Ajv({ allErrors: true });
addFormats(ajv);
const validators = new Map<string, ReturnType<typeof ajv.compile>>();
for (const [type, schema] of Object.entries(schemas)) validators.set(type, ajv.compile(schema as object));

export function validate(type: string, payload: unknown): void {
  const v = validators.get(type);
  if (!v) throw new Error(`unknown event type ${type}`);
  if (!v(payload)) throw new Error(`invalid ${type}: ${ajv.errorsText(v.errors)}`);
}
