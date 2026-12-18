# Phase 9: observability and chaos

## Contract

Written before any code. Each item says what it must prove, so a signal that proves nothing is not built.

Scope: the six Phase 5 services, the Kafka cluster and their Postgres, run the way Phase 5 runs them (Node processes on the host, Compose for Kafka and Postgres). The Phase 1 monolith and the web app are not instrumented; the kind cluster is not used (see the deviations below).

### Metrics (Prometheus, 5 s scrape)

| Metric | Labels | Proves |
| --- | --- | --- |
| `http_server_duration_seconds` (histogram) | service, route, status | Rate, errors and duration for every service endpoint. Route is the pattern, never the raw path |
| `grpc_server_duration_seconds`, `grpc_client_duration_seconds` | service, method, code | Which synchronous hop is slow or failing |
| `consumer_messages_total` | service, group, outcome (`processed`, `duplicate`, `retried`, `dead_lettered`) | Consumer behaviour per group |
| `consumer_handler_duration_seconds` | service, group | Handler cost, so a slow consumer is visible before it lags |
| `outbox_pending`, `outbox_oldest_age_seconds` | service | The relay is publishing; a dead relay or broker shows up here first |
| `saga_in_flight` (gauge), `saga_compensations_total`, `saga_completion_seconds` | status | The apply saga end to end, including the 15 s compensation target. The gauge counts only open rows (partial index); submitted and failed come from the counter and histogram |
| `errors_total` | service, where | Unhandled errors, the substitute for Sentry (see below) |
| `kafka_consumergroup_lag` | group, topic | Backlog per consumer group, from committed offsets against log end |
| `kafka_dlq_messages` | topic | Messages sitting in each dead-letter topic |
| `kafka_under_replicated_partitions`, `kafka_brokers` | | Broker loss and recovery |
| default process metrics | service | CPU seconds, heap, event loop lag, open handles. Needed for the Phase 6 idle CPU question |

Lag and DLQ counts come from a separate exporter that talks to Kafka, not from the consumers, because a dead consumer cannot report that it is dead.

### Traces (OpenTelemetry, Jaeger)

One trace per application, from `POST /applications` to the `submitted` status: HTTP, gRPC to listings and ingestion, outbox write, Kafka publish, each consumer, retries and dead-letter publishes. Context is W3C `traceparent` over HTTP and gRPC, and in Kafka headers. The outbox breaks propagation by design (the relay publishes later, in another context), so the `traceparent` is stored on the outbox row and restored by the relay.

Must prove: trace coverage is measured, not assumed. Define complete as a trace containing a span from each of applications, listings, ingestion, matching and notifications. Report the percentage over a load run and what the incomplete ones were. Sampling is 100 percent in the lab; the production setting is a ratio.

### Logs

Structured JSON on stdout, one line per event, with `service`, `level`, `msg` and `trace_id` when there is an active span, so a log line and a trace can be joined by hand. Files only. No log aggregation backend in this phase (memory, see deviations).

### Alerts and SLOs (Prometheus rules, Alertmanager, local webhook sink)

| Alert | Condition | For | Proves |
| --- | --- | --- | --- |
| `ServiceDown` | `up == 0` | 15 s | A killed process is noticed |
| `ConsumerLagHigh` | lag above 100 messages on a group | 20 s | Backlog from a dead or slow consumer (the Phase 5 plan asks for this) |
| `DeadLetterMessages` | any DLQ topic above 0 | 10 s | A poison message is noticed (the Phase 5 plan asks for this) |
| `OutboxStalled` | oldest unsent outbox row older than 30 s | 10 s | Broker or relay failure on the publish side |
| `KafkaUnderReplicated` | any partition under replicated | 15 s | A broker loss |
| `SagaCompensations` | any compensation in the last minute | 0 s | The saga is failing steps (warning) |
| `HighErrorRate` | more than 5 percent 5xx on a service | 30 s | Service-level symptom |
| `SearchLatencySLO` | search p95 above 200 ms | 2 m | The plan's search target |

SLOs, stated for the lab: search p95 under 200 ms; apply requests above 99 percent non-5xx; saga completion p95 under 15 s. The alert thresholds are chosen to fire on the chaos experiments below, and the evaluation interval is 5 s so detection times are not dominated by the interval. A production setting would use 15 to 60 s and longer `for` windows; the detection times here are lower bounds for that reason.

Alertmanager routes every alert to a webhook sink that logs receipt time, so alert latency is measured to a notification, not to a state flip in Prometheus.

### Chaos experiments (each with a hypothesis before it runs)

1. **Poison message.** Hypothesis: a resume with the poison marker reaches the DLQ after the three retries (about 7 s) and `DeadLetterMessages` notifies within 30 s of the application being created; the saga compensates; no duplicate effect.
2. **Kill the matching service under load (20 applications per second).** Hypothesis: `ServiceDown` notifies within 30 s, `ConsumerLagHigh` fires on the matching groups, applications in flight are compensated by the 15 s watchdog rather than lost, and after the restart the backlog drains with no duplicate score.
3. **Kill one Kafka broker under load.** Hypothesis: `KafkaUnderReplicated` notifies within 30 s, no acknowledged application is lost, and no application ends in a state other than `submitted` or `failed`.
4. The plan names "kill a pod or replica". A pod is a process here (kind does not fit beside Kafka, Postgres and the observability stack in 4 GB), and experiments 2 and 3 are the process kill and the broker kill. One of them gets the incident write-up in `docs/failures/`.

### Measurements

- Detection time per experiment: fault injected, alert pending, alert firing, webhook received.
- Trace coverage over a run, and the traces that were incomplete.
- Instrumentation overhead: the same load with observability off, metrics only, and metrics plus tracing, same machine, repeated.
- Use of the new signals on earlier open questions: the Phase 6 idle CPU, the Phase 5 `dial: i/o timeout`. If the signals do not explain one, the log says so.

### Out of scope

Sentry (needs an account; see deviations), Loki or any log store, Tempo (Jaeger in memory is enough for the lab), instrumenting the monolith and web app, kind-cluster pods.

## What was built

- `services/src/shared/obs.ts`: Prometheus registry and metrics, JSON logger with `trace_id`, trace helpers. `shared/tracing.ts`: OpenTelemetry setup, preloaded with `node -r`. `OBSERVABILITY=off|metrics|full` switches them, so overhead can be measured.
- Metrics on every service at `/metrics` (HTTP, gRPC server and client, consumer outcomes and duration, outbox backlog and age, saga counters, search fallbacks, process metrics). `services/src/tools/kafka-exporter.ts` on port 9308 for lag, DLQ size, members, brokers and under-replicated partitions.
- Trace propagation: W3C `traceparent` over HTTP and gRPC (instrumentation packages), and by hand over Kafka. Migration `002_outbox_traceparent.sql` (`003` for applications) stores the parent on each outbox row.
- `docker-compose.observability.yml`: Prometheus, Alertmanager, Jaeger v2 (memory store capped at 4,000 traces) and Grafana with a provisioned dashboard (`deploy/observability/`). Alert rules in `rules.yml`, a webhook sink in `scripts/phase9/webhook-sink.js` that logs the receipt time of every notification.
- `scripts/phase9/`: `chaos.js` (poison, steady, kill-matching, kill-broker), `trace-coverage.js`, `overhead.js`, `idle-cpu.js`, `idle-floor.js`, `kafkajs-timer-check.js`, `orphans.js`.
- Two fixes that the experiments forced: matching compensation tombstones, and the kafkajs idle timer. Both have a failure write-up.

## Deviations from the plan

- **No Sentry.** It needs an account and a DSN, and I do not create accounts. Caught errors increment `errors_total{where}` and are logged as JSON with the trace id. That is not Sentry: no grouping, no release tracking, no alert on a new error type. Self-hosting Sentry or GlitchTip would not fit in 4 GB beside Kafka.
- **No log store.** Logs are JSON lines in `services/.run/<service>.log`, joined to traces by `trace_id` by hand. Loki would have fit in memory but the logs were not needed to answer any question in this phase.
- **Chaos on processes and Docker containers, not pods.** The plan says "kill a pod or replica". The kind cluster does not fit with Kafka, Postgres and this stack in the 4 GB VM, so the matching service is a host process (`SIGKILL`) and the broker is a container (`docker kill`). The Helm images were not rebuilt, so the cluster deployment would serve `/metrics` and JSON logs but has no tracing preload.
- **Monolith and web not instrumented.** Only the Phase 5 services.
- **Scrape and rule interval 5 s, `for` 10 to 30 s,** chosen so detection time is not dominated by the interval. Production values are slower, so every detection time here is a lower bound.
- **Sampling 100 percent.** Fine at 20 requests per second; not at 10x (see below).
- **The machine was not quiet.** This is a laptop that was also running a game, a browser and another session's containers. Load average in the Docker VM and on the host was 7 to 20 during most runs, and two overhead attempts and one chaos rerun were visibly degraded by it (kept, labelled `contended` where it applies). Treat every latency here as "on a shared 4 GB laptop", and prefer the structural results (ordering, counts, invariants) over the absolute times.
- **Runs I discarded or kept for a reason.** The first kill-matching run started while alerts from the previous experiment were still firing (and a stale exporter process from an earlier restart was running); I deleted it and added a wait-for-quiet step to `chaos.js`. A rerun after the tombstone fix on a swapping host had 503s and p50 apply of 3.3 s; it is kept as `phase-9-chaos-kill-matching-outage30-contended.json` and not used for any claim. The clean rerun is `...-outage30-fixed.json`.

## Decisions

**1. Trace context through Kafka is propagated by hand, and the outbox carries it.** Options: the `kafkajs` instrumentation package, or manual. The package injects the active context at `producer.send`, but the outbox relay publishes later from its own loop, so every trace would break at the first hop and the context of a batch is one context. I store `traceparent` on the outbox row when the event is enqueued, and the relay opens a producer span per row as a child of it and injects that span into the message headers. Consumers extract it and open a consumer span. Cost: a nullable column per service and about 40 lines. Result: one trace per application across five services, with the retry and dead-letter hops inside it. Alternative I rejected: span links instead of parent-child, which keeps traces small but makes the Jaeger view useless for "show me this application".

**2. Lag and DLQ size come from a separate exporter.** A consumer that is dead cannot report its own lag. The exporter reads committed offsets against log end for every group and topic, and DLQ sizes. First version polled everything in sequence and flagged itself unhealthy on any failure; the broker kill showed that a failing broker is exactly when the offset calls are slow, so cluster health (brokers, under-replicated partitions) is now polled on its own every 2 s and offsets every 3 s in parallel.

**3. `DeadLetterMessages` alerts on a change, not a level.** The Phase 5 DLQ topics still held 106 messages from the Phase 5 failure tests, so `> 0` would have been firing since the first scrape. `delta(kafka_dlq_messages[2m]) > 0` fires on new messages and clears after two minutes. A standing DLQ is a ticket, not a page; I did not build the ticket.

**4. HTTP route labels are the route pattern.** `GET ^\/applications\/([^/]+)$`, never the raw path, so label cardinality is the number of routes (about 20), not the number of ids.

**5. Gauges that query Postgres share the service's pool.** The first saga gauge counted a full hour of applications with `GROUP BY status`. Under load that is a scan on a hot table, and if the pool is saturated the scrape waits for a connection, so the observer fails when the system is stressed. It now counts only open rows, which the existing partial index serves (`saga_in_flight`); submitted and failed come from a counter and a histogram. The outbox gauges use the partial index on unsent rows. A separate small pool for metrics is the better design and I did not do it.

**6. Jaeger memory storage must be capped.** With no cap the default holds up to 100,000 traces, and a single query of about 10,000 traces took the 384 MB container over its limit (OOM kill 137 during the first coverage attempt). The cap is 4,000 traces and the container 640 MB. A 100-percent-sampled trace here is about 80 spans, mostly Postgres statements, so the store holds roughly 300,000 spans. At production volume the answer is a ratio sampler (`OTEL_SAMPLE_RATIO`, parent-based) and tail sampling for errors, with Tempo or a hosted backend.

**7. Alert thresholds were chosen from the first experiment and then tested against the others.** See the scorecard. Two were wrong in shape: the lag threshold (an absolute count) and `KafkaUnderReplicated` (the `for` of 15 s alone puts it past the 30 s target).

## Results

### Chaos experiments (hypothesis first, outcome after)

Times are seconds after the fault, taken from Alertmanager webhook receipt. Raw data, including a 1 s timeline of every alert state, in `docs/benchmarks/phase-9-chaos-*.json`.

| Experiment | Hypothesis | Outcome |
| --- | --- | --- |
| Poison message (3 runs) | `DeadLetterMessages` notifies within 30 s of the application; saga compensates; no duplicate effect | Held 3 of 3, with 1 to 5 s to spare. The application failed 7.2, 8.6 and 9.2 s after submission (three retries). `SagaCompensations` notified at 8.3, 10.3 and 13.8 s, `DeadLetterMessages` at 28.3, 25.3 and 29.0 s. The 16 to 21 s between the dead-letter publish and the notification is the exporter poll (3 s), scrape (5 s), rule evaluation (5 s) and the 10 s `for`. 0 duplicates in all three |
| Kill matching, 30 s outage, 20/s | `ServiceDown` within 30 s; lag alert fires; none pending; apply keeps working; no duplicate score | Mostly held. `SagaCompensations` 17.2 s, `ServiceDown` 22.2 s, `ConsumerLagHigh` 32.2 s (after the restart). 2,002 of 2,002 applies accepted. 325 compensated, 0 pending, 0 duplicates. **Not predicted:** 323 orphan score rows. See `docs/failures/phase-9-matching-kill.md` |
| Kill matching, 60 s outage | same | Same ordering: 16.0, 21.0 and 36.0 s, the lag alert now during the outage. 952 of 2,601 compensated (37 percent) |
| Kill one Kafka broker, 30 s, 20/s (run 1) | `KafkaUnderReplicated` within 30 s; no accepted application lost; all end submitted or failed | **Partly disproved.** `KafkaUnderReplicated` notified at 39.7 s. Nothing lost (0 missing), but 213 of 2,001 applies were refused with 503, 467 of 1,788 accepted applications failed, and a second wave of alerts (lag, error rate, outbox stalled) arrived 100 to 185 s after the kill, during the recovery, not the failure |
| Kill one Kafka broker (run 2, after the exporter fix) | same | `KafkaUnderReplicated` at 34.1 s, still above 30 s. No 503s, but **1,618 of 2,001 applications failed** (81 percent), 0 missing, 0 duplicates, drained 16 s after the load |

The two broker runs disagree by a factor of three on the number of failures and I do not have a third to say which is typical. What both show: the loss of one broker with replication 3 and `min.insync.replicas` 2 lost no acknowledged application and made no duplicates, and the saga's 15 s deadline compensated a large share of in-flight applications while the cluster re-elected leaders and the consumer groups rebalanced (consumer session timeout is also 15 s). I did not isolate whether the compensation came from consumer rebalances, producer retries, or the outbox relay waiting on `acks=-1`. The `KafkaUnderReplicated` shortfall is partly the rule (`for: 15s` of the 34 s) and partly the time for the controller to publish the new ISR, which I did not measure separately.

### Traces

- Steady state, 10 applications per second for 60 s: 602 of 602 submitted applications had one trace containing spans from applications, listings, ingestion, matching and notifications and the final `notification.sent` consumer span (`phase-9-trace-coverage.json`). 100 percent.
- Under the kill-matching run (2,001 applications): 1,338 of 1,672 submitted applications could be found in Jaeger and every one of those was complete; the other 334 were not found. I cannot say whether they were evicted by the 4,000-trace cap or lost in export; the steady run fits in the cap, which is the reason it is the headline number. Failed (compensated) applications also have traces, so a failure can be followed to the step that gave up.

### Instrumentation overhead

Two measurements, one usable.

- **Request-path microbenchmark** (`scripts/phase9/overhead-micro.js`, `docs/benchmarks/phase-9-overhead-micro.json`): one server built from the shared HTTP code, 32 keep-alive connections, 12 s per cell, three interleaved rounds, tracing exported to a local black hole. On a route that does no I/O: **off 67,000 to 71,000 requests/s at 0.013 ms of server CPU per request; metrics only 67,000 to 70,000 at 0.013 to 0.014; metrics plus tracing 45,000 to 46,000 at 0.023.** Metrics cost is below the noise. Tracing adds about 0.010 ms of CPU per request (roughly 77 percent on a handler that does nothing) and about 820 bytes exported per request (one server span each: 433,512 KB over 539,088 requests). On the route with one `SELECT 1` the numbers are dominated by Postgres on a loaded machine (1,700 to 2,700 requests/s off, 3,900 to 5,200 with tracing, which cannot be a speed-up), so that route says nothing about the overhead. Real requests do far more than nothing, so the share is smaller; I did not measure the share.
- **End-to-end** (`scripts/phase9/overhead.js`, apply load through the whole saga, three modes): **no usable result.** I ran it three times and every attempt was degraded in all three modes, including with instrumentation off: apply p50 of 370 ms to 6 s against 10 to 14 ms in the clean runs, and most applications compensated. The host was swapping (about 13 GB of 14 GB swap in use, load average 15 to 19), so the run measures the laptop, not the instrumentation. The script is kept; the failed attempts are not reported as data.

### Idle CPU (Phase 6 open question)

Explained: a kafkajs timer, not our code. See `docs/failures/phase-9-idle-cpu-kafkajs-timer.md`. On the host, `matching` went from 76.9 to 16.7 millicores idle and `listings` from 45.1 to 13.8 with the workaround; with full tracing and metrics 24.7 and 20.4.

## Earlier open issues, revisited

| Issue | Did the new signals explain it? |
| --- | --- |
| Phase 6: idle CPU of 20 to 55 millicores per pod | **Yes**, by mechanism and by a host reproduction (kafkajs 1 ms timer per connection). Not re-measured inside the kind pods |
| Phase 5: `dial: i/o timeout` from k6 to the host, 3 of 8,435 requests at 2x | **No.** I did not rerun the 2x load test: the machine was swapping during the later runs, so a rerun could not have separated a real network error from host stalls. The services now expose request counts and errors per route and the exporter exposes lag, so a recurrence can be checked against the server side, but I have no new evidence and the cause is still unknown |
| Phase 7: two unexplained post-apply Terraform changes | Not addressed; nothing in this phase touches Terraform |
| Phase 8: a closed job stays 200 at the edge for up to 5 minutes | Not a mystery: it is the documented staleness budget. Nothing in this phase changes it |

## Consistency model

Metrics are sampled and eventually consistent (5 s scrape plus the exporter poll of 2 to 3 s), so a counter can lag the database by up to about 8 s. Traces are best effort: spans are batched (1 s) and dropped if the exporter cannot keep up, and the application never waits for them. The outbox `traceparent` is written in the same transaction as the event, so a trace cannot point at an event that does not exist. Logs are unbuffered stdout lines.

## Cost and what changes at 10x

Cost here is memory and CPU on a 4 GB VM: Prometheus about 60 to 120 MB, Grafana 250 to 330 MB, Jaeger 40 to 230 MB, Alertmanager 20 MB (`docker stats` samples during the runs). Instrumentation CPU is in the overhead table. At 10x:

- Ratio sampling (1 to 10 percent, parent-based) with errors always kept; the Postgres statements are most of the spans and could be dropped from traces entirely.
- A real trace backend. Jaeger memory storage is a lab tool.
- Prometheus on remote storage or a hosted free tier; per-service scrape intervals of 15 to 30 s. The metric count is about 30 series per service plus Kafka (24 groups, 12 DLQ topics), which is small.
- Alerts become burn-rate alerts against an SLO with a multi-window rule, not thresholds and a 20 s `for`; the lag alert by age of the oldest unprocessed message.
- The kafkajs workaround becomes a client upgrade.

## Not done or not verified

- Sentry; log aggregation; monolith and web instrumentation; kind-pod instrumentation and chaos.
- A pod kill in Kubernetes. The `restartPolicy`, readiness and HPA interactions are the interesting part of a real pod kill and are untested here.
- The Phase 6 HPA thresholds were not revisited after the idle CPU fix.
- The broker kill has two inconsistent runs and an unexplained 81 percent failure rate in the second.
- Alert thresholds are untuned for production traffic (5 applications per second, not 20).
- The Grafana dashboard was checked by loading it, not tuned.
