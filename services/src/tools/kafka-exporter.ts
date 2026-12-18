import http from 'http';
import client from 'prom-client';
import { makeKafka } from '../shared/kafka';
import { topics, } from '../shared/events';
import { RETRY_DELAYS_MS } from '../shared/config';

const registry = new client.Registry();
const lag = new client.Gauge({ name: 'kafka_consumergroup_lag', help: 'Log end offset minus committed offset', labelNames: ['group', 'topic'], registers: [registry] });
const dlq = new client.Gauge({ name: 'kafka_dlq_messages', help: 'Messages in a dead-letter topic', labelNames: ['topic'], registers: [registry] });
const members = new client.Gauge({ name: 'kafka_consumergroup_members', help: 'Members in the group', labelNames: ['group'], registers: [registry] });
const underReplicated = new client.Gauge({ name: 'kafka_under_replicated_partitions', help: 'Partitions whose ISR is smaller than the replica set', registers: [registry] });
const brokers = new client.Gauge({ name: 'kafka_brokers', help: 'Brokers the cluster reports', registers: [registry] });
const up = new client.Gauge({ name: 'kafka_exporter_scrape_ok', help: '1 when the last cluster metadata poll succeeded', registers: [registry] });
const offsetsOk = new client.Gauge({ name: 'kafka_exporter_offsets_ok', help: '1 when the last offset poll succeeded', registers: [registry] });

const groupTopics = new Map<string, string[]>();
const dlqTopics: string[] = [];
for (const [topic, cfg] of Object.entries(topics)) {
  for (const g of cfg.groups) {
    groupTopics.set(g, [topic]);
    if (cfg.retry === false) continue;
    groupTopics.set(`${g}.retry`, RETRY_DELAYS_MS.map((_, i) => `${g}.retry.${i + 1}`));
    dlqTopics.push(`${g}.dlq`);
  }
}

const withTimeout = <T>(p: Promise<T>, ms: number): Promise<T> =>
  Promise.race([p, new Promise<T>((_, rej) => setTimeout(() => rej(new Error('timeout')), ms))]);

async function main() {
  const admin = makeKafka('kafka-exporter').admin();
  await admin.connect();

  // Cluster health is polled first and on its own: a broker loss is exactly when the offset calls below get slow,
  // and the alert for the loss must not wait behind them.
  async function pollCluster() {
    try {
      const cluster = await withTimeout(admin.describeCluster(), 2000);
      brokers.set(cluster.brokers.length);
      const meta = await withTimeout(admin.fetchTopicMetadata(), 3000);
      let urp = 0;
      for (const t of meta.topics) for (const p of t.partitions) if (p.isr.length < p.replicas.length) urp++;
      underReplicated.set(urp);
      up.set(1);
    } catch (e) {
      up.set(0);
      process.stderr.write(JSON.stringify({ ts: new Date().toISOString(), level: 'error', msg: 'cluster poll failed', error: (e as Error).message }) + '\n');
    }
  }

  async function pollOffsets() {
    try {
      await Promise.all(
        [...groupTopics].flatMap(([group, ts]) =>
          ts.map(async (topic) => {
            const [end, committed] = await withTimeout(Promise.all([admin.fetchTopicOffsets(topic), admin.fetchOffsets({ groupId: group, topics: [topic] })]), 5000);
            const done = new Map(committed[0].partitions.map((p) => [p.partition, Number(p.offset)]));
            let total = 0;
            for (const p of end) {
              const c = done.get(p.partition) ?? -1;
              total += Math.max(0, Number(p.high) - (c < 0 ? Number(p.low) : c));
            }
            lag.set({ group, topic }, total);
          }),
        ),
      );
      const described = await withTimeout(admin.describeGroups([...groupTopics.keys()]), 5000);
      for (const g of described.groups) members.set({ group: g.groupId }, g.members.length);
      await Promise.all(
        dlqTopics.map(async (topic) => {
          const offs = await withTimeout(admin.fetchTopicOffsets(topic), 5000);
          dlq.set({ topic }, offs.reduce((n, p) => n + Number(p.high) - Number(p.low), 0));
        }),
      );
      offsetsOk.set(1);
    } catch (e) {
      offsetsOk.set(0);
      process.stderr.write(JSON.stringify({ ts: new Date().toISOString(), level: 'error', msg: 'offset poll failed', error: (e as Error).message }) + '\n');
    }
  }

  const every = (fn: () => Promise<void>, ms: number) => {
    let busy = false;
    const tick = async () => {
      if (busy) return;
      busy = true;
      await fn().finally(() => (busy = false));
    };
    void tick();
    setInterval(() => void tick(), ms);
  };
  every(pollCluster, 2000);
  every(pollOffsets, 3000);

  http
    .createServer(async (req, res) => {
      if (req.url === '/metrics') {
        res.writeHead(200, { 'content-type': registry.contentType });
        return res.end(await registry.metrics());
      }
      res.writeHead(404).end();
    })
    .listen(9308);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
