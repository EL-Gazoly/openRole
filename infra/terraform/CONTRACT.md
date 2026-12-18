# Phase 7 contract

What the infrastructure code must provide, what the pipeline needs from it, and the rules a release follows. Written before the modules; the modules and workflows are checked against it.

## Environments

| Name | What it is | How it is built |
| --- | --- | --- |
| `staging` | Everything the pipeline needs to ship a build: AWS-shaped resources from Terraform, and a throwaway kind cluster the workflow creates on the runner | `infra/terraform/envs/staging`, `.github/workflows/deploy.yml` |
| `production` | Same modules, different sizes and names. Planned target is a small VPS running k3s | `infra/terraform/envs/production`. Plan only, never applied |

AWS resources are applied against Moto (a local AWS API mock) so the modules run without an account. Cloudflare resources are validated, not applied.

## Module outputs the pipeline consumes

| Module | Input | Output | Used by |
| --- | --- | --- | --- |
| `network` | `name`, `cidr`, `admin_cidrs` | `vpc_id`, `subnet_id`, `security_group_id` | `compute` |
| `registry` | `name`, `repositories` (the eight image names) | `repository_urls` (map) | build job: where to push |
| `storage` | `name`, `backup_retention_days` | `backup_bucket`, `artifact_bucket` | database backups, Helm chart and plan artifacts |
| `iam` | `name`, `registry_arns`, `bucket_arns` | `ci_user_name`, `ci_policy_arn` | the CI identity: push images, write artifacts, nothing else |
| `compute` | `name`, `subnet_id`, `security_group_id`, `instance_type` | `instance_id`, `public_ip` | the k3s host; bootstrapped by cloud-init |
| `dns` | `domain`, `ip` | `zone_id`, `record_names` | public hostnames |

Rules for every module: inputs are typed and validated, every resource carries `Project`, `Environment` and `ManagedBy` tags, no secret values in any `.tf` file, outputs are the only way another module reads a value.

## Pipeline stages

1. `ci.yml` on every push and pull request: lint (workflow files, shell, Helm chart, Terraform format and validate), type-check and build both TypeScript projects, Terraform plan and apply against Moto, check migrations are additive.
2. `deploy.yml` on push to `main`: build the eight images, create a kind cluster, start the datastores, migrate, deploy the previous release, smoke test, canary the new release, promote or abort.
3. Production deploy: manual approval, not exercised here.

## Release rules

**Canary.** One canary pod of the changed workload runs next to the stable pods behind the same Service. It is judged over a fixed window against load. Abort if the canary pod is not ready within the readiness deadline, or if its error rate on its own pods exceeds 1 percent of at least 50 requests. Otherwise promote: roll the stable Deployment to the new tag and delete the canary. An abort leaves stable untouched. Traffic share is replica count, not a percentage: with 2 stable pods and 1 canary, about a third of requests reach the canary.

**Migration-safe deploys.** Schema changes follow expand, deploy, contract. A migration may add tables, nullable columns and indexes. It may not drop or rename anything the running release reads, because the previous release is still serving while the new one rolls out and the canary runs both versions at once. `scripts/deploy/check-migrations.sh` rejects `DROP`, `RENAME` and `SET NOT NULL` in a changed migration file. Contract steps ship as a separate migration one release later.

**Secrets.** Nothing real is committed. Terraform takes dummy Moto credentials from the environment. The workflows use only `GITHUB_TOKEN`. The chart's database password is the dev-only value already in the repository.
