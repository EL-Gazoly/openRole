# Phase 9: observability and chaos

## Contract

Written before any code. Each item says what it must prove, so a signal that proves nothing is not built.

Scope: the six Phase 5 services, the Kafka cluster and their Postgres, run the way Phase 5 runs them (Node processes on the host, Compose for Kafka and Postgres). The Phase 1 monolith and the web app are not instrumented; the kind cluster is not used (see deviations when written).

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
