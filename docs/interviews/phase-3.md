# Phase 3 interview summary: failover with Patroni

I built a three-node PostgreSQL cluster managed by Patroni, with etcd holding the leader lock and HAProxy routing writes to whichever node is currently primary. Then I tested it the way you should: I wrote to it from eight concurrent clients and killed the primary.

Each client inserts numbered rows and counts a row as acknowledged only when the database says so. After the kill I compared every acknowledged id with what existed on the new primary. Across seven kills, three async, three synchronous and one more on the rebuilt lab, no acknowledged write was lost, and the write outage was 17.8 to 21.1 seconds, inside my 30 second target. Clients saw about a thousand connection errors per run, so the application needs retries.

I am careful about what that proves. Zero loss in async mode does not make async safe. Loss only happens if the primary dies between commit and the replica receiving the WAL, and with a replica on the same laptop that window is tiny. In production I would use synchronous replication with two replicas, because losing an acknowledged job application is worse than a few milliseconds of commit latency. I also say that a process kill is the easy case, and that I did not test network partitions or disk loss. And I did not break down the 20 seconds into leader-key expiry, promotion, load balancer health checks and client reconnect, so I can only say the total.

The failure I learned the most from was in backups. My first point-in-time recovery test failed because the WAL archiver had been stuck for minutes after failovers: my archive command refused to overwrite a segment the old primary had already archived, so the new primary retried it forever and archived nothing. Live traffic was fine, which is why nothing noticed, but the cluster could not have been restored. The fix is an idempotent archive script, and the lesson is to alert on archiver failures and to run restore tests on a schedule, because an untested backup is not a backup.

At ten times the load I would add a failover-aware pooler, alert on replication lag, and test partitions.
