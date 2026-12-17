# Phase 5: microservices and messaging

## What was built

Six services under `services/`, one Node package with one entry point each: listings, search, matching, ingestion (resume upload and parsing), applications and notifications. Identity (users, sessions, roles) stays in the monolith in `apps/api`, which I did not change and which still builds. Each service has its own database on a shared Postgres container (`listings_db`, `search_db`, ...) and no service connects to another's database. Contracts came first: `services/contracts/proto`, `services/contracts/events/events.json`, `services/contracts/topics.json` and `services/db/*/001_init.sql`.

Differences from what I first planned, so nobody is surprised:

- The services are plain TypeScript with `kafkajs`, `pg` and `@grpc/grpc-js`, not NestJS apps. I wanted six small processes and a shared library I could read end to end. I did not try NestJS microservices.
- One Postgres instance with six databases, not six instances. Memory was the reason. Ownership is enforced by credentials-per-database in a real deployment; here every service uses the same user, so the isolation is by convention, not by permission.
- Services run as host Node processes (`scripts/services-run.sh`). Docker only holds Kafka and Postgres (`docker-compose.services.yml`).
- "Embeddings" are feature-hashed bag-of-words vectors (128 dimensions) and "parsing" decodes text. There is no model and no PDF parser. The messaging and saga behaviour is real, the ML is a stand-in.
- Emails are rows in an `emails` table with a unique dedupe key. No mail is sent.
- The applicant id and email arrive in the apply request body. In a full system the monolith or a gateway would put them there from the session. I did not wire the monolith to the new services.

## Kafka: topics and consumer groups, per message type

KRaft cluster, three brokers (each broker is also a controller), replication factor 3, `min.insync.replicas=2`, unclean leader election off, producers use `acks=all` and the idempotent producer. Message key is the entity the messages must stay ordered by.

| Topic | Key | Partitions | Producer (via outbox) | Consumer groups |
| --- | --- | --- | --- | --- |
| `listing.published` | listing id | 3 | listings | `search-indexer`, `matching-listing-vectors`, `notifications-alerts` |
| `application.submitted` | application id | 3 | applications | `ingestion-parser` |
| `resume.parsed` | application id | 3 | ingestion | `matching-embed` |
| `resume.embedded` | application id | 3 | matching | `matching-score` |
| `application.scored` | application id | 3 | matching | `applications-saga` |
| `employer.notify` | application id | 3 | applications | `notifications-employer` |
| `notification.sent` | application id | 3 | notifications | `applications-complete` |
| `application.compensated` | application id | 3 | applications | `matching-cleanup`, `notifications-applicant` |
| `saga.step.failed` | application id | 3 | consumer library, on dead-lettering | `applications-compensator` |
| `job.viewed` | listing id | 6 | search, direct | `search-view-counter` |

Decisions behind the table:

- One topic per event type, not one topic per service. Consumers subscribe to exactly what they handle and need no filtering. The cost is more topics (59 with retry and dead-letter topics).
- One consumer group per consumer purpose, not per service. `listing.published` has three independent groups, so a slow alert matcher never delays indexing. Each group has its own retry and dead-letter topics, so a retried message is never seen by another group.
- Keyed by application id for the saga, so every step of one application is ordered. Three partitions per topic is plenty for one laptop (see the load results). `job.viewed` has six because it carries the most traffic.
- Search to Matching is not on Kafka because the caller needs the answer now (see gRPC below).
- Views are the one best-effort path: `acks=1`, no outbox. A lost view skews a counter. Everything else uses the outbox.

## Reliability design

**Transactional outbox.** A service writes its state change and its outbound event in one local transaction (`enqueue` in `services/src/shared/outbox.ts`). A relay in the same process polls unsent rows with `FOR UPDATE SKIP LOCKED`, publishes the batch with `acks=all`, then marks them sent. A crash between publish and mark sends the event again. That is accepted, because consumers deduplicate.

**Inbox.** Every consumer inserts `(consumer_group, event_id)` into an `inbox` table in the same transaction as its effect. A redelivered event hits the primary key, the handler is skipped and the offset moves on. Effects are therefore exactly-once even though delivery is at-least-once. The inbox is never pruned; a real deployment needs retention.

**Retry topics with backoff.** A handler that throws is not retried in place. The consumer library publishes the message to `<group>.retry.1`, `.2` or `.3` with a `not-before` header, delays 1 s, 2 s and 4 s. A second consumer on the retry topics sleeps until `not-before` and then runs the same handler. A fourth failure goes to `<group>.dlq` with the error, attempt count and first-failure time in headers. Messages that fail schema validation are not retried, they go straight to the dead-letter topic. The retry consumer blocks a partition while it sleeps, which is fine at these delays and would not be fine at minutes.

**Idempotency and duplicate prevention.** `POST /applications` requires an `Idempotency-Key` header. In one transaction the service inserts the idempotency row, the `application_keys` row (the Phase 2 guard, primary key `(listing_id, applicant_id)`), the application and the outbox event. The same key and body replays the first answer (200). The same key with a different body is 422. A new key for a listing the applicant already applied to is 409. Concurrent requests serialise on those unique indexes.

**Apply saga (orchestrated by applications).** Steps: upload resume (ingestion, synchronous, before the saga), create the application (`pending`), parse (ingestion), embed and score (matching), mark `scored` and request the employer email, send the email (notifications), mark `submitted`. Each transition is a Kafka event. Compensation: when a step fails permanently, the consumer library publishes `saga.step.failed`; applications marks the application `failed`, deletes its `application_keys` row so the applicant can apply again, and emits `application.compensated`. Matching deletes the score and notifications emails the applicant. A watchdog covers silent loss: any non-terminal application past its 15 s step deadline is compensated the same way. State guards (`WHERE status = 'pending'`) make late events for a compensated application no-ops.

## gRPC or REST, per call

| Call | Protocol | Why |
| --- | --- | --- |
| Search to Matching, `ScoreListings` | gRPC | Internal, on the hot path of a search request, typed batch payload, a 500 ms deadline. If it fails, search returns the unranked page. |
| Applications to Listings, `GetListing` | gRPC | Internal synchronous validation before accepting an apply. The listing's employer email and title are copied into the application so later steps never call back. |
| Applications to Ingestion, `GetResume` | gRPC | Same: check the resume exists and belongs to the applicant before writing anything. |
| Client to listings, search, applications, ingestion, notifications | REST/JSON | Browser-facing, easy to call and debug with curl and k6, idempotency key as a header. |
| Everything that is not needed to answer the caller now | Kafka | Parsing, embedding, scoring, emails, view counting, index updates. |

I used `@grpc/proto-loader` (dynamic loading) rather than generated stubs, so there is no code generation step. The cost is no compile-time types on messages.

## Targets

| Target | Result |
| --- | --- |
| Zero duplicate applications during a retry storm | 1,000 requests for 100 applicant and listing pairs (10 concurrent per pair, half sharing a key, half with fresh keys): 100 application rows, 0 pairs with more than one, 100 employer emails, 0 duplicated. |
| A failed saga step compensated within 15 s | 3 parse failures: 7.04, 7.03 and 7.04 s from first failure to compensation. 1 employer-notify failure after the application was already `scored`: 7.04 s. The time is the retry schedule (1 + 2 + 4 s) plus about 30 ms. |

The 15 s target holds for failures the system sees: a handler that keeps throwing. For a message that is silently lost, the bound is the watchdog deadline (15 s) plus its 1 s poll. I did not test a silent loss.

## Measured results

Raw output is in `docs/benchmarks/phase-5-*.json`. Everything ran on one Mac, with Kafka and Postgres in a 4 GB Docker VM and the services and k6 competing for the same cores.

Failure tests (`scripts/phase5/failure-tests.js`):

| Test | Result |
| --- | --- |
| Kill a consumer mid-message | Ingestion was started with a 4 s sleep after commit and killed with SIGKILL while 6 applications were in flight. After restart all 6 reached `submitted` 12.8 s after the kill. 3 messages were redelivered and skipped by the inbox. 6 `resume.parsed` events, 6 scores and 6 employer emails: no duplicates. No dead-letter messages. |
| Poison message | A resume that always fails parsing went through three retries, then the dead-letter topic (headers show 4 attempts), then compensation. Two malformed messages written straight onto the topic (invalid JSON, schema-invalid) both landed on the dead-letter topic and the consumer kept working. A resume that fails twice and then parses succeeded on the third attempt after 5.2 s. |
| Duplicate event | The same `application.submitted` event id sent 5 more times: 5 skipped, still 1 parsed event, 1 score, 1 email. |
| Broker restart | Producer with `acks=all` writing continuously for 36 s. Broker 3, leader of 2 of 3 partitions, stopped for 12 s and restarted. 41,545 messages acknowledged, 0 send failures, 0 acknowledged messages missing afterwards, 0 duplicates, all partitions back to 3 of 3 in-sync replicas. |

Load test (`scripts/phase5/load-test.sh`, k6 in Docker, 60 s per level). Expected traffic is an assumption I made up for a small job board: 5 applications per second (each is a resume upload plus the apply call), 50 job views per second and 10 searches per second. The pipeline is one resume upload, one apply, and six Kafka hops.

| Load | Applies/s | Views/s | Searches/s | Applications created | Submitted | Created to submitted p50 / p95 / p99 | Peak lag (messages) | HTTP failures |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1x | 5 | 50 | 10 | 301 | 301 | 437 / 539 / 625 ms | 0 | 0 |
| 2x | 10 | 100 | 20 | 598 | 598 | 430 / 578 / 1,114 ms | 53 (view counter) | 3 of 8,435 |
| 5x | 25 | 250 | 50 | 1,501 | 1,501 | 355 / 513 / 843 ms | 51 (view counter) | 0 |
| 20x (extra) | 100 | 1,000 | 200 | 6,001 | 6,001 | 342 / 487 / 545 ms | 191 (view counter), 7 (applications) | 0 |

At 2x and 5x there was no sustained lag, no compensation and no duplicate. Lag is sampled once a second, so sub-second backlogs are invisible. The only group that ever queued was the view counter, which does one inbox insert and one update per view. At 20x it still drained within the run. I did not find the breaking point; the machine saturates somewhere above 20x of a small baseline and I stopped there. The 3 failures at 2x were `dial: i/o timeout` from the k6 container to the host. I did not find a cause and did not see them again at 5x or 20x.

Memory (Docker, `docker stats`): the three brokers sat at about 260 MB each idle and 380 to 395 MB each under load (heap capped at 256 MB each), Postgres at 51 MB idle and 136 MB under load. Around 1.3 GB of the 4 GB VM under load. The six host Node processes use 50 to 90 MB each. A three-broker replicated cluster fits, so the replicated broker test ran for real.

## What I did not do

- No silent-loss test of the saga watchdog, and no test with two brokers down (which should stop `acks=all` writes with `min.insync.replicas=2`).
- No consumer-group rebalance measurement beyond the kill test. After a SIGKILL the dead member is only dropped when the 15 s session timeout expires, which probably accounts for most of the 12.8 s recovery above (I did not measure it separately).
- No authentication between services, no TLS, no schema registry (JSON Schema is checked in the library at publish and consume).
- No outbox cleanup, no inbox pruning, no metrics endpoint beyond `/stats` counters.
- Search results come from a local index built from events; there is no backfill for listings published before the search service existed.
- The monolith and the new services are not connected. The old `listings` and `applications` tables in `apps/api` are untouched.
