# Phase 7: infrastructure as code and delivery

The contract came first: `infra/terraform/CONTRACT.md` lists what each module takes and returns, the pipeline stages, and the canary and migration rules. Everything below was built against it.

## What was built

- Terraform, version 1.17.3, in `infra/terraform`: six modules (`network`, `registry`, `storage`, `iam`, `compute`, `dns`) composed by `modules/stack`, and two environments (`envs/staging`, `envs/production`) that differ only in names, instance size and retention. 40 resources per environment.
- `infra/terraform/cloudflare`: DNS records and TLS settings for the production zone. Validated only.
- Helm canary support (`templates/canary.yaml`, `canary:` values, `values-staging.yaml`).
- `scripts/deploy/canary.js` (canary, judge, promote or abort), `scripts/deploy/check-migrations.sh` (rejects destructive migrations), `scripts/deploy/ci-local.js`, `scripts/infra/tf-bench.js`.
- `.github/workflows/ci.yml` (lint, type-check, migration check, Terraform plan and apply) and `deploy.yml` (build, stage, canary, promote, gated production job).

## What was and was not run

| Piece | State |
| --- | --- |
| Terraform staging: init, validate, plan, apply, drift, destroy | Run against Moto, 40 resources. Not real AWS |
| Terraform production and Cloudflare | `terraform validate` only. Never planned or applied: no account, no credentials |
| Canary script | Run three ways on the local kind cluster (promote, abort on errors, abort on readiness) |
| `ci.yml` commands | Run locally in a clean export of `HEAD`, all passed. The workflow itself never ran on GitHub |
| `deploy.yml` | Linted with `actionlint` only. Its steps are the ones I ran by hand in Phase 6 and here; the file as a whole, including the GHCR push and the previous-build pull, was not executed |
| `act` | Parsed all six jobs (`act -l`); I did not run any job under it. It prompts for an image choice, needs a large Ubuntu image, and the deploy job would need kind inside Docker inside a 4 GB VM |
| Production deploy job | Written, gated behind a `production` environment and a `PRODUCTION_ENABLED` variable, never exercised |

## Decisions

**LocalStack became Moto.** The plan says LocalStack. The current `localstack/localstack` image refuses to start without an account auth token, and I may not create accounts. I used `motoserver/moto`, an open-source AWS API mock, as one container with the same provider `endpoints` approach. Cost: Moto's behaviour is not AWS's. It accepted a 0 to 65535 range nowhere I looked, but I did not test how closely it enforces IAM, ECR immutability or lifecycle rules; it accepted them and stored them. A green apply here shows the HCL is well formed and internally consistent, not that AWS would accept every argument.

**Terraform and not OpenTofu.** `hashicorp/tap/terraform` installed without an account. The plan names Terraform, and OpenTofu would run the same HCL. Cost: the BSL licence, which does not matter for a portfolio project.

**One stack module, two thin environments.** Staging and production call `modules/stack` with different inputs, so they cannot drift in structure, only in values. The alternative, copying the root, is simpler to read and guarantees they will diverge. Cost: one more level of indirection when reading a plan address (`module.stack.module.network...`).

**Remote state in S3 with a lock file, against Moto.** `backend "s3"` with `use_lockfile`, partial configuration in `backend.hcl`. The state bucket is created by hand (`curl -X PUT`) because something has to exist before Terraform can store state in it. In real AWS that bootstrap would be a separate tiny root with local state. Production has no backend block yet.

**Guards in code.** `admin_cidrs` rejects `0.0.0.0/0` (verified: the plan fails with the message), backup retention below 7 days is rejected, ECR repositories are immutable and expire after 20 images, buckets block public access and are versioned and encrypted. All resources are tagged `Project`, `Environment`, `ManagedBy`.

**Secrets.** No secret value appears in any `.tf` file. The Moto credentials are `test`/`test`, set as environment variables. The workflows use `GITHUB_TOKEN` only. I did not add SSM or Secrets Manager resources: with nothing real to store they would have been decoration. The Kubernetes Secret problem from Phase 6 (a values file is not a secret store) is unchanged.

**Staging is an ephemeral kind cluster, not a persistent environment.** The workflow builds the images, starts the Compose datastores and a kind cluster on the runner, deploys the previous build as the stable release, canaries the new build, and throws everything away. It costs nothing and works on a free runner. What it cannot do is hold state between runs, so it tests deployability, not data migration against real data. I did not add a separate `staging` namespace to the lab cluster because the services have no topic or consumer group prefix: a second copy would join the same consumer groups as the first and quietly share its work.

**Canary by replica count.** A second Deployment (`search-canary`, one pod) carries the same `app.kubernetes.io/name` label as the stable pods, so the existing Service sends it a share of traffic. No ingress controller or service mesh. The cost is coarse control: with 2 stable pods the share is about a third, and I cannot say "5 percent". Measured: 126 of 390 requests through the Service (32.3 percent) failed when the canary was broken, which is the expected one in three. The judge reads the canary pod's own error rate through `kubectl port-forward` (threshold 1 percent of at least 50 requests, readiness deadline 60 s), because the Service path cannot tell which pod answered.

**Traffic splitting is per connection.** My first canary run showed 100 percent errors through the Service, equal to the direct pod. Node's default HTTP agent keeps connections alive, kube-proxy chooses a pod per connection, and every request stuck to the canary. A client with keep-alive therefore sees all-or-nothing, not a third. The script now opens a connection per request. Real clients with long-lived connections will see the same effect, which is another reason to move to an ingress with weighted routing before relying on percentages.

**Migration-safe deploys are a rule plus a cheap check.** Expand, deploy, contract: a migration may add tables, nullable columns and indexes; drops, renames, `SET NOT NULL`, column type changes and `TRUNCATE` are rejected by a grep in CI. This is a text match, not a proof. It misses a destructive change hidden inside a function body or issued by application code, and it will flag harmless statements, such as dropping an index that nothing uses. It exists to make the rule visible at review time. It was tested against a throwaway bad migration (exit 1) and the clean tree (exit 0). Nothing in this phase tests that two releases can both run against one schema; the canary does exercise that, but only for the search service, which has no migration.

**Promotion upgrades the whole release.** After the canary passes, `helm upgrade --set image.tag=<new>` rolls all eight workloads, because the pipeline builds all eight images from one commit. It took 79.5 s here. Canarying only the changed service and promoting only that service is possible with per-workload tags in the chart and would be the next step.

**Registry.** The workflow pushes to GHCR with `GITHUB_TOKEN`, which needs no account beyond GitHub. The Terraform ECR repositories are the AWS-shaped equivalent for the production path. They are not used by the workflow, so for now the pipeline and the Terraform describe two registries. I kept both and say so here rather than pretend they are connected.

## Managed versus self-hosted

Plan numbers are about 5 to 6 USD per month for a small VPS running k3s, and the plan's ceiling for production is about 10 USD per month.

| | Self-hosted (VPS, k3s, own Postgres and Kafka) | Managed (control plane, database, Kafka as services) |
| --- | --- | --- |
| Money | Fixed, about the VPS price | I did not price it. The EKS control plane alone is published at roughly 0.10 USD per hour, about 73 USD per month, from memory and not re-checked today. A managed Postgres and Kafka add more |
| Failure domain | One machine: no failover, backups are mine | Provider handles node and storage failure; I still own application mistakes |
| Time | Patching, backups, restore drills, disk and certificate issues are mine | Less of that, more IAM and networking configuration |
| Lock-in | Low: Helm chart and Compose files run anywhere | Higher: Terraform modules per provider |

For this project the budget decides it: managed everything is a factor of ten over the ceiling. Phase 3 and Phase 5 already measured what a single node gives up (no automatic failover, no broker failover). At 10x traffic I would first move Postgres to a managed service with a replica, because a restore I have drilled once is the weakest part, and keep the stateless services self-hosted.

## What went wrong or was found along the way

- **First Terraform run was not clean.** In the first full lifecycle run, the plan after a successful apply still showed 2 resources to change (`phase-7-terraform-run1.json`). I did not capture which. Two later full runs, and a manual apply and plan, showed no changes. I cannot say what caused it. Leaving the result and the doubt both in.
- **Type-check of the web app failed in a clean checkout.** `LayoutProps` is a global type Next 16 generates; a fresh checkout does not have it. The CI step now runs `next typegen` first. Found by running the workflow's commands in an exported copy, not by reading them.
- **Canary env overrides leaked between runs.** With `--reuse-values`, Helm merges maps, so a key set in one canary run stayed in the release values and later made a good canary run bad. The template now treats an empty value as no override, and the script clears the keys it set. A first attempt using `--set canary.env=null` did not work.
- **shellcheck found two real races in Phase 6 scripts**: `grep -q` at the end of a pipe under `pipefail` can fail spuriously. Fixed.
- **No unit tests exist in the repository.** The "test" part of CI is type-check, chart rendering, Terraform apply, the migration check, and the smoke test in the deploy workflow. That is thinner than the plan implies, and I did not invent tests to fill the gap.

## Measured results

All local, one Mac, single runs. Raw files are in `docs/benchmarks/phase-7-*.json`.

**Terraform lifecycle against Moto** (`phase-7-terraform.json`): validate 1.1 s, plan 2.1 s for 40 resources, apply 57.1 s, no-op plan 3.6 s (clean), destroy 35.3 s. A repository deleted outside Terraform was detected (plan: 2 to add, 1 to change) and repaired in 4.6 s, then the plan was clean. Moto's response time is not AWS's, so these say nothing about real apply times.

**Canary** (`phase-7-canary-*.json`, search service, 20 req/s for 20 s against both the Service and the canary pod):
- Bad build (canary reads a database without the `search_documents` table; it passes the readiness check and answers 500): canary pod 390 of 390 requests failed, 32.3 percent of requests through the Service failed. Aborted, stable untouched, canary gone, 32.8 s from start to finished cleanup. Blast radius for 20 s was one third of search traffic.
- Pod that never becomes ready (wrong password): aborted at the 60 s deadline, 0 requests sent to it, 60.8 s total.
- Good build: 0 of 390 failed on both paths, promoted; whole-release `helm upgrade --wait` 79.5 s, 113.8 s total. The "new" build was the same code under a new tag (`0.4.0` from `0.3.0`), so this proves the mechanism, not a code change.

**Pipeline commands, run locally** (`phase-7-ci-local.json`): sequential total 197.7 s, of which `terraform init` of three roots was 121.3 s, because each root downloads the AWS or Cloudflare provider with a cold cache. Type-checks took 1.3 s, 1.4 s and 5.3 s. GitHub runs jobs in parallel on other hardware, so this is not the real pipeline duration; the real one is unmeasured.

## Consistency, and what changes at 10x

Terraform state with a lock file gives one writer at a time; two people applying together would queue or fail, not corrupt. The canary gives eventual replacement, not atomic: for the length of the window two versions serve the same traffic, so every change must be backward compatible with the previous release, which is what the migration rule enforces. At 10x I would want weighted routing instead of replica counts, an error-rate judge fed from metrics (Phase 9) instead of a script probe, per-service promotion, and a real staging cluster with data.
