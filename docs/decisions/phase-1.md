# Phase 1: modular monolith with a read replica

## Choice

One Postgres primary and one streaming replica. The NestJS API holds two connection pools. Writes (creating a listing) go to the primary. Public reads (browse, search, listing detail) go to the replica.

## Why replicas before caching

A cache hides slow queries, and the data in it can be wrong in ways that are hard to see. A replica serves real query results and adds a second copy of the data, which we need for failover in Phase 3 anyway. It also forces the application to deal with stale reads early, while the codebase is small. Caching comes later at the edge (Phase 8), where it is cheap.

## Alternatives considered

- Redis cache in front of the primary: faster on repeat reads, but invalidation rules for filtered search are messy, and it does nothing for write load or availability.
- A single instance with a bigger machine: simplest, but a dead end for the failover work.

## Consistency model

Asynchronous streaming replication. The replica is eventually consistent. A request that writes and then reads can see old data. Right now only the public read paths use the replica. Anything that must see its own write (employer dashboard after posting, application status after applying) will read from the primary.

## Cost

- A second Postgres process and a copy of the data. On the VPS this is the biggest memory cost.
- The application has to know which pool to use for each query.
- Replication lag is something to monitor, not just assume.

## Measured result

Setup: both containers on one Mac under Docker, async replication, a one-row update on the primary polled on the replica every millisecond until it shows up, 200 runs each.

| Condition | p50 | p95 | p99 | max |
| --- | --- | --- | --- | --- |
| Idle | 0.6 ms | 2.0 ms | 2.3 ms | 44.8 ms |
| pgbench writing to the primary (about 9,700 tps) | 2.2 ms | 2.4 ms | 3.0 ms | 21.8 ms |

These numbers are from one machine with no real network between the nodes, so they are a floor. They say the replica keeps up with this load. They do not say what lag looks like across a real network or at larger write volume.

Run it yourself: `node scripts/measure-lag.js 200`.

## What changes at 10x

- More read traffic: add more replicas, and put a connection pooler (PgBouncer) in front of them.
- More write volume: lag grows when the replica falls behind on replay, and a single primary becomes the limit. That is the case for partitioning (Phase 2) and sharding (Phase 4).
- Stale reads become visible to users, so read-your-writes routing needs to be explicit.

## Known gaps

- No auth yet. Employer and job seeker accounts, resume upload and the apply flow are not built.
- The create-listing endpoint trusts the request body. It needs auth and validation before anything is public.
- Missing listing pages return HTTP 200 with a not-found message because of streaming. This matters for SEO and is fixed in Phase 8.
