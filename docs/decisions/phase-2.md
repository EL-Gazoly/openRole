# Phase 2: monthly partitioning and archiving

## Choice

`listings` and `applications` are range partitioned by `created_at`, one partition per month, plus a default partition and three months of empty partitions ahead. Partitions older than a retention window are detached and moved into an `archive` schema with `archive_old_partitions(table, months)`.

## Setup

Both tables were filled to about 2 million rows each (`db/seed-large.sql`): 2,002,000 listings and 2,000,000 applications spread over 18 months. Roughly 8% of listings are published. Everything ran on one Mac in Docker. Each query ran 5 times and the table shows the median.

## Measured result

| Query | Before (ms / buffers) | Partitioned (ms / buffers / partitions) | After archive (ms / partitions) |
| --- | --- | --- | --- |
| browse latest published | 0.01 / 21 | 0.03 / 30 / 22 | 0.04 / 16 |
| browse category + country | 0.71 / 3603 | 1.48 / 1835 / 22 | 1.85 / 16 |
| full-text search | 8.95 / 395 | 33.55 / 32708 / 22 | 31.4 / 16 |
| employer dashboard | 0.19 / 83 | 0.4 / 136 / 22 | 0.25 / 16 |
| applications for one listing | 0.01 / 4 | 0.04 / 57 / 22 | 0.03 / 16 |
| applicant history | 0.01 / 15 | 0.06 / 82 / 22 | 0.04 / 16 |
| applications in last 30 days by status | 85.64 / 40833 | 15.4 / 3532 / 5 | 15.24 / 5 |
| expiry sweep | 378.47 / 153989 | 1.24 / 655 / 22 | 1.19 / 16 |

Raw output is in `docs/benchmarks/`. Rerun with `node scripts/bench-queries.js <label> 5`.

Archiving moved 586,926 listings and the same number of applications out of the live tables in about 25 ms total, because a detach is a metadata change and not a copy. The live tables went from 2,002,000 and 2,000,000 rows to 1,415,074 and 1,413,074. Archived data takes 732 MB.

## What the numbers say

- Partitioning did not make this workload faster in general. Queries that were already served by an index got slower, from a few hundredths of a millisecond to a few tenths. Without the partition key in the filter, Postgres has to probe an index in every partition. Full-text search is the worst case: about 9 ms before, about 33 ms after, because it runs a GIN scan per partition and merges the results.
- The one query that filters on the partition key, applications in the last 30 days, dropped from 86 ms to 15 ms and touched 5 partitions instead of the whole table.
- The expiry sweep went from 378 ms to 1.2 ms, but I did not isolate why. In the unpartitioned table the planner estimated about 155,000 matching rows when the real answer was a few thousand, so it chose a sequential scan. Per-partition statistics are more accurate here. I treat this as a likely statistics effect and not a clean partitioning win.
- Archiving after partitioning cut the partitions scanned from 22 to 16 and did not change query times noticeably. What it buys is that old data leaves the hot tables and indexes cheaply.

## What partitioning cost

Postgres requires the partition key in every unique constraint, so three guarantees had to move:

- `UNIQUE (listing_id, applicant_id)` for duplicate-application prevention. It now lives in `application_keys`, a separate table that the apply flow must write in the same transaction as the application. This is the riskiest change, and Phase 5 builds on it.
- `UNIQUE (employer_id, slug)` for listings moved to `listing_slugs`. The API now inserts into it in the same transaction, and a duplicate slug returns 409.
- Foreign keys that point at `listings(id)` and `applications(id)` were dropped, because they cannot reference a partitioned primary key that includes `created_at`. Referential integrity for saved jobs, moderation events and status events is now the application's job.

Other costs: a monthly job has to create future partitions (`ensure_month_partitions`), lookups by id alone probe every partition, and the default partition silently catches rows outside every range, so it should be monitored.

## Partitioning vs archiving

Partitioning is what makes archiving cheap: detach one table instead of deleting millions of rows and vacuuming. If the only goal were removing old data, a scheduled delete would be simpler and keep every constraint. Partitioning is worth its cost here because of retention at this size plus time-range queries. For a table of 2 million rows, honestly, a single table with good indexes also works. I did it to measure it.

## Consistency

Detaching and schema-moving a partition takes a short lock on the parent. Archived rows are no longer visible through `listings`, so listing pages for archived listings would return 404. Expired listing pages need to stay reachable for SEO (Phase 8), so the retention window has to be longer than the window where we serve expired pages.

## What changes at 10x

At 20 million rows per table the sequential-scan cases in the unpartitioned table get much worse, and partition pruning matters more. The per-partition cost for non-key lookups grows with the number of partitions, so I would keep partitions few (monthly at most) and look at partitioning by hash of employer for the dashboard-style queries. Archived partitions should go to cheap storage (dump to object storage) instead of staying in the same Postgres.

## Not done

- No job creates partitions or runs the archive automatically yet.
- Applications reference listings without a foreign key, so orphaned rows are possible.
