# Phase 9 interview summary: observability and chaos

I wrote the contract first: which metrics, traces and alerts, and what each had to prove. Then I broke things on purpose, writing the hypothesis down before each run.

The services expose Prometheus metrics, JSON logs with trace ids and OpenTelemetry traces. Kafka is the hard part. The transactional outbox publishes from another context, so a library that injects the active span breaks every trace at the first hop. I store the `traceparent` on the outbox row and restore it in the relay: 602 of 602 applications had a complete five-service trace in a steady run. Lag and dead-letter size come from a separate exporter, because a dead consumer cannot report that it is dead.

Poison messages: the dead-letter alert reached a webhook 25 to 29 s after the application (target 30 s), and about 20 of those seconds are my own scrape, evaluation and `for` settings. I killed the matching service under 20 applications per second. Apply never failed, but 16 percent of applications were compensated and 323 of 325 left an orphan score row I had not predicted: consumer groups have no ordering between them, so a cleanup that only deletes loses to a late write. A tombstone plus an advisory lock fixed it (0 orphans on rerun). The first alert was the saga-compensation counter at 17 s; the lag alert came last, after recovery. Killing a Kafka broker lost no accepted application but disproved my 30 s detection hypothesis (34 to 40 s), and two runs compensated 26 and 81 percent of applications. I could not explain the gap.

The new signals also explained Phase 6's idle CPU: kafkajs re-arms a 1 ms timer on every idle connection. A guard cut idle CPU by about 70 to 80 percent.

Not done: Sentry (needs an account), log storage, pod-level chaos, and a clean end-to-end overhead number, because the laptop was swapping. Tracing costs about 0.010 ms of CPU per request on a no-op handler.
