export const KAFKA_BROKERS = (process.env.KAFKA_BROKERS ?? 'localhost:19092,localhost:19093,localhost:19094').split(',');

export function dbUrl(db: string): string {
  return process.env[`DB_URL_${db.toUpperCase()}`] ?? `postgres://openrole:openrole_dev@localhost:5480/${db}`;
}

export const RETRY_DELAYS_MS = (process.env.RETRY_DELAYS_MS ?? '1000,2000,4000').split(',').map(Number);
export const FAULTS = process.env.ENABLE_FAULTS === '1';
