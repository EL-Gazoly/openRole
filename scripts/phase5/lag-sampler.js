// Samples consumer-group lag once a second until killed. Usage: node lag-sampler.js out.jsonl
const fs = require('fs');
const { Kafka, logLevel } = require('../../services/node_modules/kafkajs');
const topics = require('../../services/contracts/topics.json');

const kafka = new Kafka({ clientId: 'lag-sampler', brokers: ['localhost:19092', 'localhost:19093', 'localhost:19094'], logLevel: logLevel.NOTHING });
const admin = kafka.admin();
const out = fs.createWriteStream(process.argv[2]);

(async () => {
  await admin.connect();
  const pairs = Object.entries(topics).flatMap(([topic, c]) => c.groups.map((group) => ({ topic, group })));
  for (;;) {
    const t0 = Date.now();
    const sample = { t: new Date().toISOString(), lag: {} };
    try {
      const highs = {};
      for (const topic of Object.keys(topics)) {
        const o = await admin.fetchTopicOffsets(topic);
        highs[topic] = Object.fromEntries(o.map((x) => [x.partition, Number(x.high)]));
      }
      for (const { topic, group } of pairs) {
        const [r] = await admin.fetchOffsets({ groupId: group, topics: [topic] });
        sample.lag[group] = r.partitions.reduce((s, p) => s + Math.max(0, highs[topic][p.partition] - Math.max(0, Number(p.offset))), 0);
      }
      out.write(JSON.stringify(sample) + '\n');
    } catch (e) {
      out.write(JSON.stringify({ t: sample.t, error: e.message }) + '\n');
    }
    await new Promise((r) => setTimeout(r, Math.max(0, 1000 - (Date.now() - t0))));
  }
})();
