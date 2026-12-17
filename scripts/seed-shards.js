const crypto = require('crypto');
const { shards, single, citus, shardIndexFor } = require('./shard-lib');

const target = process.argv[2] || 'app';
const employerCount = 2000;
const listingTarget = 200000;
const applicantPool = Array.from({ length: 50000 }, () => crypto.randomUUID());

const statuses = ['published', 'expired', 'closed'];
const seniorities = ['junior', 'mid', 'senior', 'lead'];
const countries = ['EG', 'DE', 'GB', 'AE', 'US'];
const appStatuses = ['submitted', 'in_review', 'shortlisted', 'rejected', 'hired'];

function randomBetween(a, b) {
  return a + Math.random() * (b - a);
}

function generate() {
  const employers = Array.from({ length: employerCount }, (_, i) => ({
    id: crypto.randomUUID(),
    slug: `employer-${i}`,
    name: `Employer ${i}`,
  }));

  const weights = employers.map(() => Math.random() ** 3);
  const total = weights.reduce((a, b) => a + b, 0);
  const listings = [];
  const applications = [];
  const now = Date.now();

  employers.forEach((e, i) => {
    const count = Math.max(1, Math.round((weights[i] / total) * listingTarget));
    for (let n = 0; n < count; n++) {
      const ageDays = Math.floor(randomBetween(0, 540));
      const created = new Date(now - ageDays * 86400000);
      const published = ageDays < 45;
      const listing = {
        id: crypto.randomUUID(),
        employer_id: e.id,
        category_id: 1 + Math.floor(Math.random() * 8),
        title: `Role ${i}-${n}`,
        seniority: seniorities[Math.floor(Math.random() * 4)],
        country: countries[Math.floor(Math.random() * 5)],
        status: published ? 'published' : statuses[1 + Math.floor(Math.random() * 2)],
        published_at: created,
        created_at: created,
      };
      listings.push(listing);
      applications.push({
        id: crypto.randomUUID(),
        employer_id: e.id,
        listing_id: listing.id,
        applicant_id: applicantPool[Math.floor(Math.random() * applicantPool.length)],
        status: appStatuses[Math.floor(Math.random() * 5)],
        created_at: new Date(created.getTime() + 7200000),
      });
    }
  });
  return { employers, listings, applications };
}

async function insertAll(pool, data) {
  await pool.query(
    `INSERT INTO categories (id, slug, name)
     SELECT g, 'cat-' || g, 'Category ' || g FROM generate_series(1, 8) g ON CONFLICT DO NOTHING`,
  );
  await pool.query(
    `INSERT INTO employers (id, slug, name) SELECT * FROM unnest($1::uuid[], $2::text[], $3::text[])`,
    [data.employers.map((e) => e.id), data.employers.map((e) => e.slug), data.employers.map((e) => e.name)],
  );
  const batch = 5000;
  for (let i = 0; i < data.listings.length; i += batch) {
    const l = data.listings.slice(i, i + batch);
    await pool.query(
      `INSERT INTO listings (id, employer_id, category_id, title, seniority, country, status, published_at, created_at)
       SELECT * FROM unnest($1::uuid[], $2::uuid[], $3::smallint[], $4::text[], $5::text[], $6::char(2)[],
                            $7::text[], $8::timestamptz[], $9::timestamptz[])`,
      [l.map((x) => x.id), l.map((x) => x.employer_id), l.map((x) => x.category_id), l.map((x) => x.title),
       l.map((x) => x.seniority), l.map((x) => x.country), l.map((x) => x.status),
       l.map((x) => x.published_at), l.map((x) => x.created_at)],
    );
  }
  for (let i = 0; i < data.applications.length; i += batch) {
    const a = data.applications.slice(i, i + batch);
    await pool.query(
      `INSERT INTO applications (id, employer_id, listing_id, applicant_id, status, created_at)
       SELECT * FROM unnest($1::uuid[], $2::uuid[], $3::uuid[], $4::uuid[], $5::text[], $6::timestamptz[])`,
      [a.map((x) => x.id), a.map((x) => x.employer_id), a.map((x) => x.listing_id),
       a.map((x) => x.applicant_id), a.map((x) => x.status), a.map((x) => x.created_at)],
    );
  }
}

function split(data) {
  const parts = shards.map(() => ({ employers: [], listings: [], applications: [] }));
  for (const e of data.employers) parts[shardIndexFor(e.id)].employers.push(e);
  for (const l of data.listings) parts[shardIndexFor(l.employer_id)].listings.push(l);
  for (const a of data.applications) parts[shardIndexFor(a.employer_id)].applications.push(a);
  return parts;
}

(async () => {
  const data = generate();
  console.log(`generated ${data.employers.length} employers, ${data.listings.length} listings, ${data.applications.length} applications`);

  for (const t of target.split(',')) {
    if (t === 'app') {
      const parts = split(data);
      await Promise.all(parts.map((p, i) => insertAll(shards[i], p)));
      parts.forEach((p, i) => console.log(`shard${i}: ${p.employers.length} employers, ${p.listings.length} listings, ${p.applications.length} applications`));
    } else if (t === 'single') {
      await insertAll(single, data);
      console.log('single loaded');
    } else if (t === 'citus') {
      await insertAll(citus, data);
      console.log('citus loaded');
    }
  }

  const perEmployer = {};
  for (const l of data.listings) perEmployer[l.employer_id] = (perEmployer[l.employer_id] || 0) + 1;
  const [bigEmployer, bigCount] = Object.entries(perEmployer).sort((a, b) => b[1] - a[1])[0];
  const bigListing = data.listings.find((l) => l.employer_id === bigEmployer);
  const medianEmployer = Object.entries(perEmployer).sort((a, b) => a[1] - b[1])[Math.floor(employerCount / 2)];
  require('fs').writeFileSync('/tmp/shard-seed.json', JSON.stringify({
    bigEmployer, bigCount, bigListing: bigListing.id, medianEmployer: medianEmployer[0], medianCount: medianEmployer[1],
    applicant: data.applications[0].applicant_id,
  }));
  process.exit(0);
})();
