import { makeKafka } from '../shared/kafka';
import { topics } from '../shared/events';
import { RETRY_DELAYS_MS } from '../shared/config';

async function main() {
  const admin = makeKafka('topic-tool').admin();
  await admin.connect();
  const specs: { topic: string; numPartitions: number; replicationFactor: number }[] = [];
  for (const [topic, cfg] of Object.entries(topics)) {
    specs.push({ topic, numPartitions: cfg.partitions, replicationFactor: 3 });
    if (cfg.retry === false) continue;
    for (const group of cfg.groups) {
      for (let n = 1; n <= RETRY_DELAYS_MS.length; n++) specs.push({ topic: `${group}.retry.${n}`, numPartitions: 3, replicationFactor: 3 });
      specs.push({ topic: `${group}.dlq`, numPartitions: 1, replicationFactor: 3 });
    }
  }
  specs.push({ topic: 'durability.test', numPartitions: 3, replicationFactor: 3 });
  const created = await admin.createTopics({ topics: specs, waitForLeaders: true });
  console.log(created ? `created topics (${specs.length} requested)` : 'all topics already exist');
  await admin.disconnect();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
