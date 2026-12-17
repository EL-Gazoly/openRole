# Phase 5 interview summary: microservices and messaging

I split the job board into six services (listings, search, matching, ingestion, applications, notifications), each with its own database, using gRPC where the caller needs an answer now and Kafka for everything else. Identity stayed in the monolith.

Two patterns carry the design. A service writes its state and its outbound event in one local transaction (a transactional outbox) and a relay publishes it, so an event is never lost and never sent for a rolled-back change. Delivery is at-least-once, so each consumer records the event id in an inbox table in the same transaction as its effect, which makes the effect exactly-once.

Applying is a saga: pending, parsed, embedded, scored, employer notified, each step a Kafka event. A step that fails three times on backoff retry topics goes to a dead-letter topic, and the applications service compensates by marking the application failed and freeing the duplicate-guard row.

I measured the failures I claimed to handle. SIGKILL on the parser mid-message: messages were redelivered, the inbox skipped three, no duplicate events or emails. A resume that always fails was compensated 7.0 seconds after its first failure, inside my 15 second target. A retry storm of 1,000 requests for 100 pairs produced exactly 100 applications. A broker leading two of three partitions was stopped for 12 seconds under `acks=all`: 41,545 acknowledged messages, none lost.

Load was less interesting than expected. At 2x, 5x and 20x of an invented baseline there was no sustained consumer lag; the limit is my laptop, which I did not find.

I found one real bug: a failure handler that threw after dead-lettering made the message dead-letter twice. I did not test a silently lost message, which only a 15 second watchdog covers. And this is a lot of machinery for a board this size; the monolith was fine.
