# Failure write-up: the Phase 6 idle CPU was a kafkajs timer, found with a CPU profile

## What was open

Phase 6 recorded that every service pod used 20 to 55 millicores with no traffic and that I did not know why. Changing the outbox poll interval and removing the probes had not helped, so the HPA threshold was raised to hide it. The note said the next step was a profile, not more guessing.

## What the new tooling showed

Process metrics (`process_cpu_seconds_total`) reproduced it on the host, outside Kubernetes: 37 to 63 millicores idle for each of the six services (listings 37, search 40, ingestion 45, applications 56, notifications 56, matching 63). `listings` has no consumers at all, so consumers were not the cause.

A `--cpu-prof` of an idle `listings` over 75 s was 81 percent idle, with the active part dominated by Node timer machinery (`processTimers`, `listOnTimeout`, `insert`, `setTimeout`) and `scheduleCheckPendingRequests` in `kafkajs/src/network/requestQueue`. Nothing in our code appeared.

Minimal processes, 45 s each (`scripts/phase9/idle-floor.js`, `docs/benchmarks/phase-9-idle-floor.json`): an empty process, an HTTP server, a gRPC server and a Postgres pool all measured 0 millicores. A connected kafkajs producer measured 32 and a consumer 34 to 36, even with `enforceRequestTimeout: false`, so the request-timeout interval was not it either.

## Root cause

In kafkajs 2.2.4, `RequestQueue.scheduleCheckPendingRequests` computes `scheduleAt = throttledUntil - Date.now()`. With no throttling `throttledUntil` is 0, so the delay is a large negative number and `setTimeout` runs it after 1 ms. The callback calls `checkPendingRequests`, which calls `scheduleCheckPendingRequests` again. Every broker connection therefore re-arms a 1 ms timer forever. Counted directly on one idle producer: 859 `checkPendingRequests` calls per second and 35.6 millicores.

## Fix and measurement

`services/src/shared/kafka.ts` wraps the method so that it does nothing when nothing is pending and the connection is not throttled. The next request checks the queue itself. Guarded by an exact kafkajs version check and disabled with `KAFKAJS_IDLE_FIX=0`.

One idle producer: 35.6 to 1.0 millicores, 859 to 0 checks per second (`scripts/phase9/kafkajs-timer-check.js`). Whole services, 45 s idle (`docs/benchmarks/phase-9-idle-cpu-*-fix.json`):

| Service | As shipped | With the fix | With the fix and full tracing and metrics |
| --- | --- | --- | --- |
| listings | 45.1 | 13.8 | 20.4 |
| matching | 76.9 | 16.7 | 24.7 |

Most of the remaining 14 millicores in `listings` is the 100 ms outbox poll (1.6 millicores with the poll at 60 s). That is consistent with Phase 6's poll-interval test not helping: the poll was a minor part, and the dominant part did not move with it.

## What this does not show

- It was measured on host Node processes, not in the kind pods. The cluster was not run in this phase, so the 20 to 55 millicores in pods is explained by mechanism and by the host reproduction, not re-measured there.
- It does not say the HPA settings should go back to 50 m; that needs the pods measured again.
- The patch touches a library's private module. The cleaner fix is upgrading kafkajs or moving to a maintained client; I did not check whether a newer release has fixed it.
