# Failure write-up: dead-lettered message written twice

## What happened

My first poison-message run looked right at a glance: the unparseable resume went through three retries, reached the dead-letter topic, and the application was compensated. But I had produced two malformed messages onto `application.submitted` by hand, and the dead-letter topic grew by three, not two.

## Detection

The test prints the growth of `ingestion-parser.dlq` before and after. Expected 2, got 3, so one message had been written twice.

## Root cause

When a message is dead-lettered, the consumer library writes it to the dead-letter topic and then, if the payload has an `application_id`, publishes a `saga.step.failed` event so the saga compensates. My second hand-made message had `application_id: "nope"`. Building the event validates it against its schema, where the id must be a UUID, so that call threw. The throw happened inside the message handler after the dead-letter write had succeeded. kafkajs treats a thrown handler as a failed message and redelivers it, so the message went to the dead-letter topic again, and again on the next delivery. It ended after one extra copy of that message (3 instead of 2). I did not trace why kafkajs stopped redelivering at that point.

Nothing about the poison message itself was wrong. The failure handler was not safe to run twice, and it could fail after its first side effect.

## Impact

A permanently bad message could write extra copies to the dead-letter topic. Nothing was lost or applied twice, because the effects are behind the inbox. In production it would have been noise that is hard to see without counting the dead-letter topic.

## Fix

The saga failure event is now only built when `application_id` looks like a UUID. Otherwise the message is dead-lettered and nothing more. I reran the poison test: the dead-letter topic grew by exactly 2 for the 2 malformed messages and by 3 for the 3 parse failures, and the consumer stayed healthy.

## What I would still change

The failure path is still two separate writes (dead-letter topic, then saga event), so a crash between them redelivers the message and writes the dead-letter copy again. That is acceptable for a dead-letter topic, but the compensation relies on the second write. The watchdog catches it after 15 s. Writing both in a Kafka transaction would close the gap; I did not try that.

## Two smaller findings from the same phase

- My retry-storm script opened 1,000 connections at once and got `ECONNRESET` from the Node HTTP server. That was the test client, not the service. I capped it at 100 concurrent requests.
- The first 2x load run had 3 `dial: i/o timeout` errors from the k6 container to the host out of 8,435 requests. I could not reproduce them at 5x or 20x and I do not know the cause.
