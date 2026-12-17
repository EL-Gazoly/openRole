const L = require('./lib');
(async () => {
  const listing = await L.createListing();
  const applicant = L.randomUUID();
  const resume = await L.uploadResume(applicant);
  await L.sleep(1500);
  const t0 = Date.now();
  const r = await L.apply(listing, applicant, resume);
  console.log('apply', r.status, r.body);
  const done = await L.waitStatus(r.body.application_id, ['submitted', 'failed']);
  console.log('final', Date.now() - t0, 'ms', JSON.stringify(done));
  const s = await L.http('GET', `${L.URLS.search}/search?q=backend&applicant_id=${applicant}`);
  console.log('search', s.body.ranked, s.body.results.length, s.body.results[0]);
  const e = await L.db('notifications_db').query('SELECT to_email, kind FROM emails');
  console.log('emails', e.rows);
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
