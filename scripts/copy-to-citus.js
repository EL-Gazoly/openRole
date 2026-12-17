const { single, citus } = require('./shard-lib');

const batch = 5000;

async function copy(table, columns, casts) {
  const { rows } = await single.query(`SELECT ${columns.join(', ')} FROM ${table}`);
  for (let i = 0; i < rows.length; i += batch) {
    const part = rows.slice(i, i + batch);
    const args = columns.map((c) => part.map((r) => r[c]));
    const unnest = casts.map((t, n) => `$${n + 1}::${t}[]`).join(', ');
    await citus.query(`INSERT INTO ${table} (${columns.join(', ')}) SELECT * FROM unnest(${unnest})`, args);
  }
  console.log(`${table}: ${rows.length} rows`);
}

(async () => {
  await copy('categories', ['id', 'slug', 'name'], ['smallint', 'text', 'text']);
  await copy('employers', ['id', 'slug', 'name'], ['uuid', 'text', 'text']);
  await copy('listings',
    ['id', 'employer_id', 'category_id', 'title', 'seniority', 'country', 'status', 'published_at', 'created_at'],
    ['uuid', 'uuid', 'smallint', 'text', 'text', 'char(2)', 'text', 'timestamptz', 'timestamptz']);
  await copy('applications',
    ['id', 'employer_id', 'listing_id', 'applicant_id', 'status', 'created_at'],
    ['uuid', 'uuid', 'uuid', 'uuid', 'text', 'timestamptz']);
  process.exit(0);
})();
