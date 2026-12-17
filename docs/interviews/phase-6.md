# Phase 6 interview summary: containers and Kubernetes

I packaged the eight workloads (six services, the NestJS API and the Next.js web app) into multi-stage images that run as a non-root user without dev dependencies, and deployed them to a local kind cluster with one Helm chart whose per-workload values drive Deployments, Services and autoscalers. Kafka and Postgres stayed in Docker Compose and joined the kind network, because a 4 GB Docker VM could not also hold three brokers as pods, and stateful systems on Kubernetes are a separate topic.

The interesting work was making rollouts actually safe. Readiness checks the database, and on SIGTERM a pod fails readiness, keeps serving briefly, closes keep-alive connections, then disconnects its Kafka consumers. With `maxUnavailable: 0`, a rolling update under 1x load had 0 failed HTTP requests out of 8,443, and all 601 applications finished. A bad release (wrong database password) was held back by readiness and rolled back in 11.5 seconds.

My first bad-release test also taught me something. It had zero HTTP failures but 83 compensated applications, because the broken pods still joined the Kafka consumer groups and failed messages. Readiness protects traffic, not consumption. A startup preflight that exits before joining any group fixed it, and I reran the test to confirm.

Autoscaling worked: at 10x load, applications and search scaled from 2 to 4 pods within about 45 seconds with 0 failures in 105,044 requests. Scale-in did not happen in my window, and I found every pod idles at 20 to 55 millicores for a reason I never identified, so I sized requests around that.

My take: Kubernetes is worth it for independent releases and safe rollbacks, not for eight services on one machine, where Compose is enough.
