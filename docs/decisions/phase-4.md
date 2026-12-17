# Phase 4: sharding by employer

## Choice

Shard key: `employer_id`. Everything that belongs to an employer lives on that employer's shard: the employer row, its listings, and the applications to those listings. Applications carry a denormalized `employer_id` so they can be placed without looking up the listing. Small reference data (categories) is copied to every shard. Users, sessions and resumes stay in the identity database, outside the shards.

Placement is a hash with a directory: `md5(employer_id) mod 64` gives a bucket, and a directory maps each bucket to a shard (`scripts/shard-lib.js`). I built it first in the application (three Postgres containers and a router), then repeated it with Citus (a coordinator and two workers), using the same data in both.

## Why employer

- A listing's applications, the employer dashboard and the applicant-status updates employers make are all scoped to one employer, so they hit one shard.
- The duplicate-application rule is unique on `(listing_id, applicant_id)`. A listing belongs to exactly one employer, so the rule stays a local unique constraint on one shard. This was the main thing I wanted to keep after Phase 2 moved it into a separate table.
- Joins between employers, listings and applications stay local.

## Setup

200,205 listings and 200,205 applications for 2,000 employers (`scripts/seed-shards.js`). Listings per employer are skewed: the largest employer has 395 listings, the median has 50. The same data went into a single Postgres, three shards and Citus. Everything ran on one Mac in Docker, so the containers share CPU and disk. The Citus image is amd64 only, so it ran emulated on this machine. That makes its absolute numbers unfair, and I only trust the plans from it.

The three shards ended up with 68,029, 68,283 and 63,893 listings.

## Measured result: reads

Median milliseconds, 50 runs each, measured from a Node client (raw output in `docs/benchmarks/phase-4-*.json`):

| Query | Single node | 3 app-level shards | Citus (emulated) | Shards touched |
| --- | --- | --- | --- | --- |
| employer dashboard | 0.27 | 0.31 | 0.52 | 1 |
| applications for one listing | 0.19 | 0.19 | 0.37 | 1 |
| newest 20 published (global) | 0.23 | 0.34 | 2.63 | all |
| published count by category (global) | 0.68 | 0.42 | 3.11 | all |
| one applicant's history | 0.22 | 0.26 | 2.07 | all |

At 200,000 rows a single node is already fast, and sharding does not make reads faster. The single-employer queries cost the same as before, and the global ones cost a little more because of the extra round trips and the merge in the application. The one exception is the aggregate, which got faster because the three shards compute their partial counts in parallel.

## Measured result: writes

16 concurrent writers inserting applications for random employers, 15 seconds each:

| Setup | Inserts per second |
| --- | --- |
| single node | 11,942 |
| 3 app-level shards | 17,980 |
| Citus (emulated) | 6,680 |

Three shards gave about 50% more insert throughput on a machine where they compete for the same cores and disk. A real gain needs separate hardware, so I would not quote this as a scaling factor. Citus is slower here, but I cannot separate emulation cost from the coordinator hop and the distributed-transaction overhead.

## What Citus did and did not change

Citus made the placement and routing automatic. `EXPLAIN` shows a single-employer query as one task on one worker, and the global category count as a plan with 32 tasks (one per shard) that is merged on the coordinator. It created 32 shards per table, so rebalancing means moving shards between workers without touching the application.

It did not remove the constraints. Every unique key must include the distribution column, so the primary keys became `(employer_id, id)` and the duplicate-application rule became `(employer_id, listing_id, applicant_id)`. That is the same trade-off I hit in Phase 2.

## The cross-shard query problem

Sharding by employer makes employer-scoped work fast and makes every other question expensive.

1. Global browse and search (newest jobs, filter by category and country). No shard has the whole answer, so the application sends the query to every shard, takes the top N from each, and merges. Latency is set by the slowest shard, and the work grows with the shard count. Deep pagination is worse: page 50 needs the first 1,000 rows from every shard, so it has to be keyset pagination ("after this timestamp and id"), not offsets.
2. Global aggregates. Counts and sums can be merged from partial results. Exact distinct counts and percentiles cannot.
3. Applicant-centric reads. An applicant's history spans employers, hence shards. With three shards almost every applicant has rows on all of them, so a lookup index would save nothing here. With dozens of shards an index of `(applicant_id, shard)` starts to pay off. I did not build or measure it.
4. Operations that touch two homes. Applying to a job writes an application on the employer's shard and reads the applicant's resume from the identity database. There is no distributed transaction between them, so Phase 5 turns this into a saga with an outbox.
5. Hot tenants. All of one employer's data sits on one shard, so one very large employer cannot be spread out. In my data the biggest employer is only 395 listings, which is not a test of this.

My solution for the public site: do not serve global search from the shards at all. Phase 5 extracts a search service with its own index fed by listing events, so the shards only answer employer-scoped questions. The scatter-gather code in `scripts/bench-shards.js` is what the system would do without that service, and it is acceptable at a handful of shards.

## Hash vs range vs directory

I measured how many employers change shard when going from 3 to 4 shards (`scripts/rebalance-sim.js`, 20,000 ids):

| Scheme | Keys moved |
| --- | --- |
| hash, `mod N` | 74.6% |
| range on the first hex digit of the id | 55.9% |
| hash into 64 buckets with a directory, moving only some buckets | 24.8% |

- Hash mod N spreads load evenly and needs no lookup, but changing N moves almost everything.
- Range keeps related keys together and allows range scans, but hot ranges are common (new tenants all land at one end when ids are sequential), and splitting a range is manual work.
- A directory of buckets costs a small lookup table, but lets me move one bucket at a time. That is the one I chose. The 24.8% is close to the minimum of 25%, because a fourth shard should end up with a quarter of the data.

## Cost

- Every query now needs a shard key, or fans out. Code that forgets the key silently becomes a full scatter.
- Schema changes must be applied to every shard, and a failed rollout leaves shards on different versions.
- Foreign keys stop at the shard boundary, so integrity with the identity database is the application's job.
- Operating three databases instead of one, each needing its own replicas (Phase 3) and backups.

## What changes at 10x

At 2 million employer-scoped rows I would expect a single well-indexed node to still cope, so I would not shard yet. Sharding becomes worth its cost when the write rate or the data size exceeds what one primary can do, which I did not reach in this lab. At that point I would use Citus or similar and not my own router, because online shard moves and distributed query planning are hard to get right, and I would keep global search outside the shards.

## Not done

- No resharding was run. The directory makes it possible, and the simulation shows how much data moves, but I did not copy buckets between live shards.
- No hot-tenant or shard-failure test.
- Citus numbers are from an emulated image and should not be compared to the others in absolute terms.
