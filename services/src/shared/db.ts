import { Pool, PoolClient } from 'pg';
import { dbUrl } from './config';

export function makePool(db: string, max = 10): Pool {
  return new Pool({ connectionString: dbUrl(db), max });
}

export async function tx<T>(pool: Pool, fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    const out = await fn(c);
    await c.query('COMMIT');
    return out;
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
