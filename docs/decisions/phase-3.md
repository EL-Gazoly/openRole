# Phase 3: high availability with Patroni

## Choice

A three-node lab (`docker-compose.ha.yml`): three Postgres 17 nodes managed by Patroni, one etcd node for leader election, and HAProxy in front. HAProxy sends writes (port 5450) to whichever node answers `/primary` on the Patroni REST API, and reads (port 5451) to nodes that answer `/replica`. Patroni uses `pg_rewind` so a former primary can rejoin as a replica.

Failure detection settings: `ttl: 15`, `loop_wait: 3`, `retry_timeout: 4`. WAL is archived to a shared volume for point-in-time recovery.

## Alternatives considered

- Repmgr or a hand-written promote script: less moving parts, but the leader lock, fencing and the REST health endpoints are the hard part, and Patroni already does them.
- A managed database (RDS, Neon): good for production, useless for learning what failover does.
- Raft inside Postgres (no external store): not available in stock Postgres.

## How the test works

`scripts/failover-test.js` runs 8 concurrent writers through HAProxy. Each writer inserts a numbered row, and an insert counts as acknowledged only when the database returns success. A failed insert is retried with the same id (`ON CONFLICT DO NOTHING`). After 8 seconds the script kills the current leader with `docker kill`, keeps writing for 40 more seconds, and then compares every acknowledged id with the rows on the new primary. Write outage is the longest gap between two successful inserts.

## Measured result

Seven kills in total (raw output in `docs/benchmarks/phase-3-failover-*.json`):

| Mode | Run | Acknowledged writes | Acknowledged writes lost | Client errors | Write outage |
| --- | --- | --- | --- | --- | --- |
| async | 1 | 73,138 | 0 | 1,168 | 19.6 s |
| async | 2 | 80,174 | 0 | 1,008 | 17.8 s |
| async | 3 | 71,138 | 0 | 1,272 | 21.1 s |
| sync | 1 | 67,609 | 0 | 1,194 | 20.3 s |
| sync | 2 | 70,585 | 0 | 1,112 | 19.2 s |
| sync | 3 | 71,862 | 0 | 1,064 | 18.3 s |

A seventh async run on the rebuilt lab (after fixing the archive command) lost 0 acknowledged writes with a 20.4 s outage.

Target from the plan: recovery under 30 seconds with no acknowledged write lost. All seven runs met it.

Point-in-time recovery: I took a base backup, inserted more rows, noted a timestamp, dropped the table on the live cluster, and restored to the noted timestamp from the base backup plus archived WAL. All 2,000 rows came back. Restore took 1.6 s, but the data set was tiny, so that number says nothing about a real database. Run it with `scripts/pitr-test.sh`.

## What the numbers do and do not say

- Zero loss in async mode does not mean async replication is safe. A write is only lost if the primary dies in the short window between commit and the replica receiving the WAL. With a replica on the same machine that window is microseconds, and seven kills never landed in it. On a real network, or with a replica under load, it is wider. Synchronous mode closes the window by design, and its cost here was not visible in throughput (68k to 72k writes in the test period against 71k to 80k for async, with run-to-run noise larger than the difference).
- The 17.8 to 21.1 second outage is a client-visible number, and I did not split it into parts. It includes the leader key expiring (up to the 15 second ttl), the election and promotion, HAProxy noticing the new primary (1 second checks, two failures to mark down), and the client's reconnect behavior. I would need traces to say which part dominates.
- `docker kill` is a process death with the disk intact. It is not a power loss, a disk failure or a network partition, which are harder.

## Synchronous vs asynchronous replication

- Asynchronous: the primary commits without waiting. Fastest and the primary never blocks, but a failover can lose the last few commits. With Patroni, `maximum_lag_on_failover` only decides which replicas are eligible, it does not prevent loss.
- Synchronous (`synchronous_mode: true`): a commit waits until one standby has the WAL. A failover to the sync standby does not lose acknowledged writes. The cost is commit latency equal to a round trip to the standby. In the non-strict mode I used, Patroni falls back to asynchronous when no standby is available, so the guarantee disappears exactly when a replica is down. `synchronous_mode_strict` keeps the guarantee but blocks writes in that case.

For job applications, losing an acknowledged application is worse than a few extra milliseconds, so production should use synchronous mode with at least two replicas. The single-node production setup in the plan has no failover at all, so the HA results come from this lab only.

## Consistency model

Writes go to one primary. Reads on port 5451 come from replicas and can be slightly stale. After a failover, the old primary is rewound and rejoins as a replica, so any commits it accepted but never shipped are discarded. In async mode those would be silent losses.

## Cost

- Three Postgres nodes plus etcd and HAProxy is 5 containers. Docker on my machine has 4 GB, and I stopped the Phase 1 and 2 stack before starting the lab.
- A single etcd node is a single point of failure for leader election in this lab. A real deployment needs three etcd nodes.
- Failover timing is a trade: lowering `ttl` shortens the outage but makes false failovers more likely during a slow disk or a GC pause.

## What changes at 10x

Longer WAL streams mean replicas lag more under load, so async loss windows grow and synchronous commit latency becomes visible. At that point I would add a connection pooler (PgBouncer) that survives failover, monitor replication lag as an alert, and run the failover test with a network partition and not only a process kill.

## Not done

- Backup retention, backup verification on a schedule, and base backups of replicas are not set up. The WAL archive and the restore path work; nothing runs them automatically.
- No network partition or disk-failure test.
- The application is not yet pointed at the HA endpoint. It still uses the Phase 1 primary and replica.
