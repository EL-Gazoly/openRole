# Failure write-up: killing matching under load compensated 16 percent of applications and left orphan scores

## What happened

Chaos experiment 2. 20 applications per second for 100 s, `SIGKILL` on the matching service 25 s in, restart 30 s later. Raw output: `docs/benchmarks/phase-9-chaos-kill-matching-outage30.json` (the clean first run) and `...-outage60.json` (a 60 s outage).

The hypothesis written beforehand: `ServiceDown` notifies within 30 s, `ConsumerLagHigh` fires, in-flight applications are compensated by the 15 s watchdog and none stay pending, apply keeps succeeding, and the backlog drains with no duplicate score after the restart.

Most of it held. The part nobody wrote down did not: 325 of 2,002 applications ended `failed`, and 323 of those 325 still had a row in `matching_db.application_scores` after matching came back.

## Timeline (30 s outage, seconds from the start of the run; fault at 24.6 s)

| Signal | Notified at | After the kill |
| --- | --- | --- |
| `SagaCompensations` (first compensation) | 41.8 s | 17.2 s |
| `ServiceDown` (matching) | 46.7 s | 22.2 s |
| `ConsumerLagHigh` (matching-embed) | 56.7 s | 32.2 s, 2.2 s after the restart |

With a 60 s outage the same alerts arrived 16.0 s, 21.0 s and 36.0 s after the kill, the last one during the outage. Times are Alertmanager webhook receipt, with a 5 s scrape and rule interval, so they are lower bounds for a production setting.

Apply never failed: 2,002 of 2,002 accepted, p95 21 ms, because matching is not on the apply path. Nothing was lost (0 missing, 0 duplicate scores, 0 duplicate employer emails) and nothing stayed pending (drained 1.0 s after the load ended).

## Detection

Three signals, three different jobs, and the order was not the one I expected.

- The symptom-based alert (`SagaCompensations`) came first, at 17 s, because the saga watchdog fires 15 s after a step stops making progress. It says users are affected.
- `ServiceDown` came second. It says why, but only for processes that Prometheus scrapes.
- `ConsumerLagHigh` came last and, for a 30 s outage, only after recovery had started. A lag threshold of 100 messages needs 5 s at 20 applications per second to be crossed and then a 20 s `for`. At the Phase 5 expected rate of 5 per second it would take 20 s to cross, so it would not have fired at all in a 30 s outage. An absolute count is the wrong shape for this alert; a group with no members (`kafka_consumergroup_members`) or lag that is older than a bound would fire faster. I did not build that.

## Root cause of the orphan rows

Compensation publishes `application.compensated`. The matching service consumes it in `matching-cleanup` and deletes the score. While matching was dead, `resume.parsed` events kept arriving. After the restart each consumer group resumed on its own, with no ordering between groups. `matching-embed` and `matching-score` worked through their backlog and inserted scores for applications that had already been compensated, and `matching-cleanup` had often already run. The delete found nothing to delete, then the score arrived. The `application.scored` event that followed was ignored by the saga (the application was no longer `pending`), which is why nothing visible went wrong.

An at-least-once pipeline gives no order across groups, so a cleanup that only deletes cannot be correct against a late writer.

## Fix

Migration `services/db/matching/003_compensation_tombstones.sql` adds `compensated_applications`. The cleanup handler records the application there and deletes the score; the score handler checks the table and skips. Both take `pg_advisory_xact_lock(hashtext(application_id))` first, so a score and its compensation serialise whichever order they arrive in.

Rerun of the same experiment after the fix (`phase-9-chaos-kill-matching-outage30-fixed.json`): 2,001 accepted, 329 compensated, **0 orphan score rows** (`phase-9-orphans-after-fix.json`; before: `phase-9-orphans-before-fix.json`, 323 of 325). One run each; the machine was not otherwise quiet (see the decision log).

## What I would still change

- The 15 s step deadline and the 15 s consumer session timeout are the same number. Any consumer that is down for one session timeout compensates everything in flight at that moment, including applications that would have finished a few seconds later. A 30 s outage cost 16 percent of applicants a retry; a 60 s outage cost 37 percent (952 of 2,601). That is the trade the deadline makes, but it should be a stated one, and the deadline should sit above the rebalance time.
- The embed step still runs for applications that were already compensated. It is wasted work, not a correctness problem.
- A lag alert by age or by empty group, as above.
