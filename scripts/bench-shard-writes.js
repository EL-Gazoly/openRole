const crypto = require('crypto');
const { single, citus, shardFor } = require('./shard-lib');

const mode = process.argv[2] || 'single';
const workers = Number(process.argv[3] || 16);
const seconds = Number(process.argv[4] || 15);

const insert = `INSERT INTO applications (id, employer_id, listing_id, applicant_id, status)
                VALUES ($1, $2, $3, $4, 'submitted')`;

const poolFor = {
  single: () => single,
  citus: () => citus,
  app: (employerId) => shardFor(employerId),
}[mode];

(async () => {
  const { rows: pairs } = await single.query(
    'SELECT employer_id, id AS listing_id FROM listings ORDER BY random() LIMIT 5000',
  );
  let done = 0;
  let failed = 0;
  const end = Date.now() + seconds * 1000;

  async function worker() {
    while (Date.now() < end) {
      const p = pairs[Math.floor(Math.random() * pairs.length)];
      try {
        await poolFor(p.employer_id).query(insert, [crypto.randomUUID(), p.employer_id, p.listing_id, crypto.randomUUID()]);
        done++;
      } catch (e) {
        failed++;
      }
    }
  }

  await Promise.all(Array.from({ length: workers }, worker));
  console.log(JSON.stringify({ mode, workers, seconds, inserts: done, failed, inserts_per_second: Math.round(done / seconds) }));
  process.exit(0);
})();
