# Failure write-up: WAL archiver stuck after failover

## What happened

My first point-in-time recovery test failed. The restored server started, replayed WAL up to a certain point and then stopped with `recovery ended before configured recovery target was reached`. The base backup was fine. Some WAL files that should have been in the archive were missing.

## Detection

I looked at `pg_stat_archiver` on the live primary. It showed `failed_count = 24`, a failing file from timeline 1 (`000000010000000000000003`), and a last successful archive that was minutes old. The archiver was failing continuously, and nothing else in the lab had noticed.

## Root cause

The archive command was `test ! -f /archive/%f && cp %p /archive/%f`. It refuses to overwrite an existing file, which is the usual advice. But after failovers, the new primary had `.ready` files for segments that the previous primary had already archived under the same name. The command failed on the first of them. Postgres retries the oldest failing file forever and archives nothing after it, so every newer segment piled up unarchived, and the archive had a hole exactly where the table drop happened.

## Impact

None on live traffic. The cluster kept serving writes, and failover itself was fine. The impact was on recoverability: for a stretch of time the cluster could not have been restored to a point in time, and without the restore test nobody would have known. This is the kind of failure that only shows up when you try to restore.

## Fix

Replaced the command with `infra/patroni/archive.sh`: if the file already exists and its content is identical, report success. If it exists and differs, fail loudly. Otherwise copy to a temporary name and rename, so a partial file never appears in the archive. I rebuilt the lab, ran a failover under load, and the restore test passed (2,000 of 2,000 rows restored to the target time).

## What I would monitor

- Alert when `pg_stat_archiver.failed_count` increases, and when the age of `last_archived_time` exceeds a few minutes on an active primary.
- Run the restore test on a schedule, not once.

## A second, smaller finding

The first replica build in the lab hung for over a minute because `pg_basebackup` waits for a spread checkpoint on the primary. I set `checkpoint: fast` for base backups in the Patroni config. After the rebuild, both replicas were streaming within the 50 seconds I waited.
