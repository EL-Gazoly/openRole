import { Pool } from 'pg';
import { log } from './obs';

export const pools: Pool[] = [];
export const state = { draining: false, kafkaCrashed: false };

const hooks: Array<() => Promise<unknown>> = [];
export const onShutdown = (fn: () => Promise<unknown>) => hooks.push(fn);

export async function readiness(): Promise<string | null> {
  if (state.draining) return 'draining';
  if (state.kafkaCrashed) return 'kafka consumer crashed';
  try {
    await Promise.all(pools.map((p) => p.query('SELECT 1')));
  } catch (e) {
    return `db: ${(e as Error).message}`;
  }
  return null;
}

let installed = false;
export function installShutdown(close: () => Promise<void>) {
  if (installed) return;
  installed = true;
  const drainMs = Number(process.env.SHUTDOWN_DRAIN_MS ?? 0);
  const stop = async () => {
    if (state.draining) return;
    state.draining = true;
    log.info('shutdown: draining');
    const force = setTimeout(() => process.exit(1), 20000);
    force.unref();
    await new Promise((r) => setTimeout(r, drainMs));
    await close();
    await Promise.allSettled(hooks.map((h) => h()));
    await Promise.allSettled(pools.map((p) => p.end()));
    log.info('shutdown: done');
    process.exit(0);
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}

export async function preflight(): Promise<void> {
  let last = '';
  for (let i = 0; i < 5; i++) {
    try {
      await Promise.all(pools.map((p) => p.query('SELECT 1')));
      return;
    } catch (e) {
      last = (e as Error).message;
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
  log.error('preflight failed, exiting before joining any consumer group', last, { where: 'preflight' });
  process.exit(1);
}
