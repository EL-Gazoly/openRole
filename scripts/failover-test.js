const { Pool } = require('../apps/api/node_modules/pg');
const { execSync } = require('child_process');

const label = process.argv[2] || 'async';
const workers = Number(process.argv[3] || 8);
const warmupMs = 8000;
const afterMs = 40000;
const compose = 'docker compose -f docker-compose.ha.yml';

const pool = new Pool({
  connectionString: 'postgresql://openrole:openrole_dev@localhost:5450/openrole',
  max: workers,
  connectionTimeoutMillis: 2000,
  query_timeout: 4000,
});
pool.on('error', () => {});

const sh = (cmd) => execSync(cmd, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function findLeader() {
  for (const [name, port] of [['patroni1', 8008], ['patroni2', 8009], ['patroni3', 8010]]) {
    try {
      if (sh(`curl -s -o /dev/null -w '%{http_code}' localhost:${port}/primary`) === '200') return name;
    } catch (e) {}
  }
  return null;
}

let nextId = 1;
const acked = new Set();
const errors = [];
const successTimes = [];
let stop = false;

async function worker() {
  while (!stop) {
    const id = nextId++;
    for (;;) {
      try {
        await pool.query('INSERT INTO ha_events (id) VALUES ($1) ON CONFLICT DO NOTHING', [id]);
        acked.add(id);
        successTimes.push(Date.now());
        break;
      } catch (e) {
        errors.push({ t: Date.now(), msg: e.message.slice(0, 80) });
        if (stop) return;
        await sleep(100);
      }
    }
    await sleep(2);
  }
}

(async () => {
  await pool.query('DROP TABLE IF EXISTS ha_events');
  await pool.query('CREATE TABLE ha_events (id bigint PRIMARY KEY, written_at timestamptz DEFAULT now())');

  const runners = Array.from({ length: workers }, worker);
  await sleep(warmupMs);

  const leader = findLeader();
  const ackedBeforeKill = acked.size;
  const killedAt = Date.now();
  sh(`docker kill openrole-ha-${leader}-1`);
  console.error(`killed ${leader} with ${ackedBeforeKill} acknowledged writes`);

  await sleep(afterMs);
  stop = true;
  await Promise.all(runners);

  successTimes.sort((a, b) => a - b);
  let maxGap = 0;
  for (let i = 1; i < successTimes.length; i++) maxGap = Math.max(maxGap, successTimes[i] - successTimes[i - 1]);
  const newLeader = findLeader();

  const { rows } = await new Pool({
    connectionString: 'postgresql://openrole:openrole_dev@localhost:5450/openrole',
  }).query('SELECT id FROM ha_events');
  const present = new Set(rows.map((r) => Number(r.id)));
  const lost = [...acked].filter((id) => !present.has(id));

  console.log(JSON.stringify({
    label,
    workers,
    killed: leader,
    new_leader: newLeader,
    acknowledged_writes: acked.size,
    acknowledged_before_kill: ackedBeforeKill,
    rows_on_new_primary: present.size,
    acknowledged_writes_lost: lost.length,
    client_errors: errors.length,
    write_outage_ms: maxGap,
    distinct_error_messages: [...new Set(errors.map((e) => e.msg))],
  }, null, 2));

  sh(`${compose} start ${leader}`);
  process.exit(0);
})();
