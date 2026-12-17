# Phase 2 interview summary: partitioning

I took the two big tables in my job board, listings and applications, loaded about 2 million rows into each, and partitioned them by month on created_at. Then I measured eight representative queries before and after, and I wrote the old months into an archive schema.

The result surprised me, and it is the part I like to talk about. Partitioning did not make things faster in general. Lookups that were already indexed got slower, because without the partition key in the filter Postgres probes the index in every partition. Full-text search went from about 9 ms to about 33 ms for that reason. The one query that filters on the partition key, applications in the last 30 days, went from 86 ms to 15 ms and touched 5 partitions instead of the whole table. The expiry sweep dropped from 378 ms to 1.2 ms, but I did not isolate why. The unpartitioned planner misestimated the row count, so I credit statistics, not partitioning.

The real benefit is maintenance. Archiving 587,000 listings and as many applications took about 25 ms, because detaching a partition is a metadata change. Deleting the same rows would have meant a long transaction and a vacuum.

The real cost is constraints. A unique constraint on a partitioned table must include the partition key. That broke duplicate-application prevention, which was a unique index on listing and applicant. I moved it into a small separate table that is written in the same transaction as the application, and I did the same for listing slugs. I also had to drop foreign keys that pointed at the partitioned tables, so some integrity checks now live in application code.

If asked whether I would partition at 2 million rows, I say probably not for performance. A single table with good indexes is fine at that size. I did it to learn the trade-offs and to prepare for failover and sharding work, where the same constraint rules show up again.

At ten times the data I would keep partitions monthly, move archives to object storage, and consider hash partitioning by employer.
