# Phase 1 interview summary: read replicas

I built a job board as a modular monolith: a NestJS API and a Next.js frontend on top of PostgreSQL. The part worth talking about is how reads and writes are split.

The database has one primary and one streaming replica. The API keeps two connection pools. Creating a listing writes to the primary. Browsing and searching listings read from the replica, using a full-text search column with a GIN index. Public pages are read-heavy, so that is where a replica pays off first.

I put the replica in before adding a cache. A cache is quick to add, but it brings invalidation rules for every filter combination, and it does not give me a second copy of the data. I need that copy for the failover work later, and the replica also forced me to decide early which queries can tolerate stale data. Public browsing can. An employer who just posted a listing and wants to see it cannot, so those reads will go to the primary.

Replication is asynchronous, so the replica is eventually consistent. I measured the lag instead of assuming it. I updated a row on the primary and polled the replica until the change showed up, 200 times. At idle the p50 was 0.6 ms and the p95 was 2.0 ms. With about 9,700 writes per second hitting the primary from pgbench, the p50 was 2.2 ms and the p95 was 2.4 ms. I always add the caveat that both nodes ran on one laptop with no real network between them, so those numbers are a best case.

The cost is a second Postgres process and the need to pick a pool for every query. At ten times the traffic I would add more replicas behind PgBouncer. At ten times the writes, replicas do not help, and that is the reason for the partitioning and sharding phases.

What I would do differently: add read-your-writes routing from the start instead of leaving it as a known gap.
