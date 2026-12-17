# Phase 4 interview summary: sharding

I sharded the job board by employer. Each employer's data, meaning its listings and the applications to them, lives on one shard, and I built the routing twice: first in the application with three Postgres instances and a bucket directory, then with Citus, using the same 200,000 listings and 200,000 applications.

I picked employer as the key because most work is scoped to one employer, and because the duplicate-application rule is unique on listing and applicant. A listing belongs to one employer, so the rule stays a plain local constraint. That was the property I needed to keep.

Then I measured, and the honest result is that sharding did not help reads at this size. A single node answered everything in under a millisecond. Employer-scoped queries cost the same on a shard, and global queries got slightly slower because the application has to ask every shard and merge. Writes were about 50% faster with three shards, 18,000 against 12,000 inserts per second, but all the containers share one laptop's cores and disk, so I do not present that as a scaling factor. At this size I would not shard.

The part worth discussing is what you pay for. Every question that is not employer-scoped fans out: global search, an applicant's history, and deep pagination, which has to become keyset pagination. My answer for the public site is to keep global search out of the shards entirely, with a search service that has its own index. Applying to a job also crosses the shard and the identity database, so there is no transaction there, and I treat it as a saga.

I also compared placement schemes by measuring how many keys move when adding a fourth shard. Hash mod N moved 75%, a range scheme moved 56%, and hashing into 64 buckets with a directory moved 25%, which is about the minimum, because I can move a bucket at a time. That is why I chose the directory.

Citus did the routing and the 32-way fan-out automatically, and I could see it in the plans. It still required the distribution column in every primary and unique key. My Citus image ran emulated on an arm laptop, so I only trust its plans, not its timings. I did not run an actual resharding, only the simulation.

At ten times the data I would use Citus and not my own router.
