// Idle CPU of minimal Node processes, to find which dependency sets the floor seen in the services.
// Usage: node scripts/phase9/idle-floor.js [seconds]
const { spawn, execSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '../..');
const seconds = Number(process.argv[2] || 45);
const only = process.argv[3];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const cpu = (pid) => {
  const [m, s] = execSync(`ps -o cputime= -p ${pid}`).toString().trim().split(':');
  return Number(m) * 60 + Number(s);
};

const cases = {
  'empty process (timer every 1 h)': `setInterval(() => {}, 3600e3)`,
  'http server listening': `require('http').createServer((q, r) => r.end('x')).listen(0)`,
  'grpc-js server listening': `
    const grpc = require('@grpc/grpc-js'); const s = new grpc.Server();
    s.bindAsync('0.0.0.0:0', grpc.ServerCredentials.createInsecure(), () => {});`,
  'pg pool, one query, then idle': `
    const { Pool } = require('pg'); const p = new Pool({ connectionString: 'postgres://openrole:openrole_dev@localhost:5480/listings_db', max: 10 });
    p.query('select 1');`,
  'kafkajs idempotent producer connected, then idle': `
    const { Kafka, logLevel } = require('kafkajs');
    const k = new Kafka({ clientId: 'floor', brokers: ['localhost:19092','localhost:19093','localhost:19094'], logLevel: logLevel.NOTHING });
    k.producer({ idempotent: true, maxInFlightRequests: 1 }).connect();`,
  'kafkajs plain producer connected, then idle': `
    const { Kafka, logLevel } = require('kafkajs');
    const k = new Kafka({ clientId: 'floor2', brokers: ['localhost:19092','localhost:19093','localhost:19094'], logLevel: logLevel.NOTHING });
    k.producer().connect();`,
  'kafkajs plain producer, enforceRequestTimeout false': `
    const { Kafka, logLevel } = require('kafkajs');
    const k = new Kafka({ clientId: 'floor3', brokers: ['localhost:19092','localhost:19093','localhost:19094'], logLevel: logLevel.NOTHING, enforceRequestTimeout: false });
    k.producer().connect();`,
  'kafkajs consumer (one group, one topic), enforceRequestTimeout false': `
    const { Kafka, logLevel } = require('kafkajs');
    const k = new Kafka({ clientId: 'floor4', brokers: ['localhost:19092','localhost:19093','localhost:19094'], logLevel: logLevel.NOTHING, enforceRequestTimeout: false });
    (async () => { const c = k.consumer({ groupId: 'floor4' }); await c.connect(); await c.subscribe({ topic: 'durability.test' }); await c.run({ eachMessage: async () => {} }); })();`,
  'kafkajs consumer (one group, one topic), default': `
    const { Kafka, logLevel } = require('kafkajs');
    const k = new Kafka({ clientId: 'floor5', brokers: ['localhost:19092','localhost:19093','localhost:19094'], logLevel: logLevel.NOTHING });
    (async () => { const c = k.consumer({ groupId: 'floor5' }); await c.connect(); await c.subscribe({ topic: 'durability.test' }); await c.run({ eachMessage: async () => {} }); })();`,
};

(async () => {
  const out = [];
  for (const [name, code] of Object.entries(cases)) {
    if (only && !name.includes(only)) continue;
    const child = spawn('node', ['-e', code + ';setInterval(() => {}, 3600e3)'], { cwd: path.join(root, 'services'), stdio: 'ignore' });
    await sleep(15000);
    const c0 = cpu(child.pid);
    await sleep(seconds * 1000);
    const c1 = cpu(child.pid);
    child.kill('SIGKILL');
    const r = { case: name, seconds, millicores: Number((((c1 - c0) / seconds) * 1000).toFixed(1)) };
    console.log(JSON.stringify(r));
    out.push(r);
    await sleep(1000);
  }
  if (!only) fs.writeFileSync(path.join(root, 'docs/benchmarks/phase-9-idle-floor.json'), JSON.stringify(out, null, 1) + '\n');
  process.exit(0);
})();
