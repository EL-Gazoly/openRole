import { Controller, Get, Inject, ServiceUnavailableException } from '@nestjs/common';
import { Pool } from 'pg';
import { PRIMARY, REPLICA } from '../db/db.module';

@Controller('health')
export class HealthController {
  constructor(
    @Inject(PRIMARY) private readonly primary: Pool,
    @Inject(REPLICA) private readonly replica: Pool,
  ) {}

  @Get()
  ok() {
    return { status: 'ok' };
  }
  @Get('ready')
  async ready() {
    try {
      await Promise.all([this.primary.query('SELECT 1'), this.replica.query('SELECT 1')]);
    } catch (e) {
      throw new ServiceUnavailableException((e as Error).message);
    }
    return { status: 'ready' };
  }
  @Get('replication')
  async replication() {
    const p = await this.primary.query(
      `SELECT state, pg_wal_lsn_diff(pg_current_wal_lsn(), replay_lsn)::bigint AS lag_bytes
         FROM pg_stat_replication`,
    );
    const r = await this.replica.query(
      `SELECT pg_is_in_recovery() AS in_recovery,
              extract(epoch FROM now() - pg_last_xact_replay_timestamp())::float AS replay_delay_seconds`,
    );
    return { primary: p.rows, replica: r.rows[0] };
  }
}
