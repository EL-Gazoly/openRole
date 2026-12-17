const { Pool } = require('../apps/api/node_modules/pg');

const primary = new Pool({ connectionString: 'postgres://openrole:openrole_dev@localhost:5440/openrole' });
const replica = new Pool({ connectionString: 'postgres://openrole:openrole_dev@localhost:5441/openrole' });

const runs = Number(process.argv[2] || 200);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function once(i) {
  const marker = `lag-probe-${Date.now()}-${i}`;
  const start = process.hrtime.bigint();
  await primary.query(`UPDATE users SET headline = $1 WHERE email = 'admin@openrole.test'`, [marker]);
  for (;;) {
    const { rows } = await replica.query(`SELECT headline FROM users WHERE email = 'admin@openrole.test'`);
    if (rows[0].headline === marker) break;
    await sleep(1);
  }
  return Number(process.hrtime.bigint() - start) / 1e6;
}

(async () => {
  const times = [];
  for (let i = 0; i < runs; i++) times.push(await once(i));
  times.sort((a, b) => a - b);
  const pct = (p) => times[Math.min(times.length - 1, Math.floor(times.length * p))].toFixed(1);
  console.log(`runs=${runs} p50=${pct(0.5)}ms p95=${pct(0.95)}ms p99=${pct(0.99)}ms max=${times[times.length - 1].toFixed(1)}ms`);
  await primary.end();
  await replica.end();
})();
