# Failure write-up: a bad release kept pods out of the load balancer but not out of Kafka

## What happened

I tested a bad release on purpose: `helm upgrade` with a wrong database password, under the 1x k6 load, then `helm rollback`. The rollout behaved as designed for HTTP. The new pods failed readiness, the old pods kept serving, k6 saw 8,444 requests and 0 failures, and `helm rollback` finished in 6.7 s.

But 83 of 601 applications created during the test ended `failed` (compensated), instead of `submitted`. The same load on a good release had none.

## Detection

The test script counts applications by status after the load ends. The HTTP failure count was zero, so only the status count showed it. Without that count this would have looked like a perfect result.

## Root cause

Readiness decides which pods receive traffic from the Service. It has no say over what a pod does with Kafka. In each service, `main()` joined its consumer groups before it started the HTTP server, and the readiness probe runs on the HTTP server. A pod with a bad database URL therefore started, joined `ingestion-parser`, `matching-embed` and the other groups, was assigned partitions, and failed every message it received at the inbox insert. Failed messages go to the retry topics and, after three attempts, to the dead-letter topic, and the saga compensates the application. The healthy pods could not take those partitions back until the bad pods were gone.

So the safety net (readiness plus `maxUnavailable: 0`) protected the request path and left the event path unprotected.

## Impact

83 applications compensated in a 120 s run. They are recoverable, since compensation frees the applicant to apply again, but in a real incident that is 14 percent of applicants told their application failed while the release looked healthy to every HTTP check.

## Fix

Each service now runs a preflight at the start of `main()`: it queries every database pool it owns, retries for 5 s, and exits with status 1 if that still fails. The pod crash-loops before joining any consumer group. I reran the same test: the new pods crash-looped, `helm upgrade --wait --timeout 60s` timed out at 60.5 s, `helm rollback` took 11.5 s, and 601 of 601 applications were submitted with none compensated. Both results are in `docs/benchmarks/` (`phase-6-bad-deploy-before-preflight.json` and `phase-6-bad-deploy-rollback.json`).

## What I would still change

- The preflight checks only Postgres. A bad Kafka setting, a wrong gRPC address, or a schema mismatch after a migration would not be caught. A broader answer is to start consuming only after readiness has passed once.
- Rollback took 11.5 s here versus 6.7 s earlier. I ran each once and did not investigate the difference; it is probably the number of pods and crash-looping pods being replaced, but I do not know.
- A canary release (one pod, watch error and dead-letter rates, then continue) would catch this class of failure without a human reading status counts.
