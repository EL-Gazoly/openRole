// Runs the ci.yml commands in a clean export of HEAD and times each stage. Not GitHub: same commands, local machine.
// Usage: node scripts/deploy/ci-local.js > docs/benchmarks/phase-7-ci-local.json   (Moto on localhost:4566)
const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const repo = path.join(__dirname, '../..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'openrole-ci-'));
spawnSync('sh', ['-c', `git -C ${repo} archive HEAD | tar -x -C ${dir}`]);
const env = { ...process.env, AWS_ACCESS_KEY_ID: 'test', AWS_SECRET_ACCESS_KEY: 'test', AWS_REGION: 'eu-central-1', TF_IN_AUTOMATION: '1' };
const tf = 'infra/terraform';

const stages = [
  ['lint: actionlint', 'actionlint .github/workflows/*.yml'],
  ['lint: shellcheck', 'shellcheck -S warning scripts/deploy/*.sh scripts/k8s/*.sh'],
  ['lint: helm lint and template', 'helm lint deploy/helm/openrole -f deploy/helm/openrole/values-staging.yaml >/dev/null && helm template o deploy/helm/openrole -f deploy/helm/openrole/values-staging.yaml >/dev/null && helm template o deploy/helm/openrole --set canary.enabled=true --set canary.tag=x --set "canary.workloads={search}" >/dev/null'],
  ['typecheck: services', 'cd services && npm ci --silent && npx tsc --noEmit -p tsconfig.json'],
  ['typecheck: apps/api', 'cd apps/api && npm ci --silent && npx tsc --noEmit -p tsconfig.json'],
  ['typecheck: apps/web', 'cd apps/web && npm ci --silent && npx next typegen >/dev/null && npx tsc --noEmit -p tsconfig.json'],
  ['terraform: fmt', `terraform fmt -check -recursive ${tf}`],
  ['terraform: init and validate (3 roots)', `for d in envs/staging envs/production cloudflare; do terraform -chdir=${tf}/$d init -backend=false -input=false >/dev/null && terraform -chdir=${tf}/$d validate >/dev/null || exit 1; done`],
  ['terraform: plan, apply, drift check against Moto', `curl -fsS -X PUT http://localhost:4566/openrole-ci-state >/dev/null && cd ${tf}/envs/staging && sed -i.bak 's/openrole-tfstate/openrole-ci-state/' backend.hcl && terraform init -reconfigure -input=false -backend-config=backend.hcl >/dev/null && terraform plan -input=false -var-file=staging.tfvars -out=ci.tfplan >/dev/null && terraform apply -input=false ci.tfplan >/dev/null && terraform plan -input=false -var-file=staging.tfvars -detailed-exitcode >/dev/null`],
  ['terraform: destroy (cleanup, not in workflow)', `cd ${tf}/envs/staging && terraform destroy -auto-approve -input=false -var-file=staging.tfvars >/dev/null`],
];

const out = [];
for (const [name, cmd] of stages) {
  const t0 = process.hrtime.bigint();
  const r = spawnSync('bash', ['-c', `set -euo pipefail; ${cmd}`], { cwd: dir, env, encoding: 'utf8' });
  out.push({ stage: name, seconds: Math.round(Number(process.hrtime.bigint() - t0) / 1e7) / 100, ok: r.status === 0, error: r.status === 0 ? undefined : (r.stderr || r.stdout).trim().split('\n').slice(-5).join(' | ') });
}
spawnSync('rm', ['-rf', dir]);
const sum = (f) => Math.round(out.filter(f).reduce((a, s) => a + s.seconds, 0) * 100) / 100;
console.log(JSON.stringify({
  date: new Date().toISOString(), note: 'ci.yml commands run sequentially on one Mac, warm npm cache. GitHub runs jobs in parallel on other hardware, so this is not the real pipeline duration.',
  sequentialTotalSeconds: sum((s) => !s.stage.includes('cleanup')), stages: out,
}, null, 2));
