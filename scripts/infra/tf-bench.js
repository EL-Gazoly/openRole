// Runs the staging environment through a full lifecycle against Moto and records wall-clock times.
// Usage: node scripts/infra/tf-bench.js > docs/benchmarks/phase-7-terraform.json   (Moto on localhost:4566)
const { spawnSync } = require('child_process');
const path = require('path');

const root = path.join(__dirname, '../../infra/terraform/envs/staging');
const env = { ...process.env, AWS_ACCESS_KEY_ID: 'test', AWS_SECRET_ACCESS_KEY: 'test', AWS_REGION: 'eu-central-1', TF_IN_AUTOMATION: '1' };
const steps = [];

function tf(name, args, expectCodes = [0]) {
  const t0 = process.hrtime.bigint();
  const r = spawnSync('terraform', args, { cwd: root, env, encoding: 'utf8' });
  const seconds = Number(process.hrtime.bigint() - t0) / 1e9;
  const out = (r.stdout + r.stderr).replace(/\x1b\[[0-9;]*m/g, '');
  const summary = (out.match(/(Plan|Apply complete|Destroy complete)[^\n]*/) || out.match(/Error:[^\n]*/) || [''])[0];
  const ok = expectCodes.includes(r.status);
  const detail = ok ? undefined : out.split('\n').filter((l) => /^\s*[~+-] |will be|Error/.test(l)).slice(0, 20);
  steps.push({ step: name, seconds: Math.round(seconds * 100) / 100, exit: r.status, ok, summary, detail });
  return out;
}

function ecrDeleteRepo(name) {
  const r = spawnSync('curl', ['-s', '-X', 'POST', 'http://localhost:4566/', '-H', 'Content-Type: application/x-amz-json-1.1',
    '-H', 'X-Amz-Target: AmazonEC2ContainerRegistry_V20150921.DeleteRepository',
    '-H', 'Authorization: AWS4-HMAC-SHA256 Credential=test/20260101/eu-central-1/ecr/aws4_request, SignedHeaders=host, Signature=x',
    '-d', JSON.stringify({ repositoryName: name, force: true })], { encoding: 'utf8' });
  return r.stdout.slice(0, 120);
}

const vf = ['-var-file=staging.tfvars', '-no-color'];
tf('destroy-leftovers', ['destroy', '-auto-approve', ...vf]);
tf('init', ['init', '-reconfigure', '-backend-config=backend.hcl', '-no-color']);
tf('validate', ['validate', '-no-color']);
tf('plan-fresh', ['plan', ...vf, '-out=bench.tfplan']);
tf('apply', ['apply', '-auto-approve', '-no-color', 'bench.tfplan']);
tf('plan-after-apply', ['plan', ...vf, '-detailed-exitcode'], [0]);
const deleted = ecrDeleteRepo('openrole-staging/search');
tf('plan-after-manual-delete', ['plan', ...vf, '-detailed-exitcode'], [2]);
tf('apply-repair-drift', ['apply', '-auto-approve', ...vf]);
tf('plan-after-repair', ['plan', ...vf, '-detailed-exitcode'], [0]);
const bad = tf('plan-rejects-open-admin-cidr', ['plan', ...vf, '-var', 'admin_cidrs=["0.0.0.0/0"]'], [1]);
tf('destroy', ['destroy', '-auto-approve', ...vf]);
spawnSync('rm', ['-f', 'bench.tfplan'], { cwd: root });

const v = spawnSync('terraform', ['version', '-json'], { encoding: 'utf8' }).stdout;
console.log(JSON.stringify({
  date: new Date().toISOString(), target: 'Moto (motoserver/moto) on localhost:4566, not real AWS',
  terraform: v ? JSON.parse(v).terraform_version : null,
  manual_delete_response: deleted,
  rejected_message_found: /must not be open to the whole internet/.test(bad.replace(/\s+/g, ' ')),
  steps,
}, null, 2));
