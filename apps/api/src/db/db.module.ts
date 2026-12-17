import { Global, Module } from '@nestjs/common';
import { Pool } from 'pg';

export const PRIMARY = Symbol('PRIMARY_POOL');
export const REPLICA = Symbol('REPLICA_POOL');

const primaryUrl =
  process.env.DATABASE_URL ?? 'postgres://openrole:openrole_dev@localhost:5432/openrole';
const replicaUrl =
  process.env.REPLICA_DATABASE_URL ?? 'postgres://openrole:openrole_dev@localhost:5433/openrole';
@Global()
@Module({
  providers: [
    { provide: PRIMARY, useFactory: () => new Pool({ connectionString: primaryUrl, max: 10 }) },
    { provide: REPLICA, useFactory: () => new Pool({ connectionString: replicaUrl, max: 10 }) },
  ],
  exports: [PRIMARY, REPLICA],
})
export class DbModule {}
