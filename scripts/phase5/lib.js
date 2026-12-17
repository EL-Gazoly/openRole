const { randomUUID } = require('crypto');
const { Pool } = require('../../services/node_modules/pg');

const URLS = {
  listings: 'http://localhost:4101',
  search: 'http://localhost:4102',
  applications: 'http://localhost:4103',
  matching: 'http://localhost:4104',
  ingestion: 'http://localhost:4105',
  notifications: 'http://localhost:4106',
};

const pools = {};
const db = (name) =>
  (pools[name] ??= new Pool({ connectionString: `postgres://openrole:openrole_dev@localhost:5480/${name}`, max: 5 }));

async function http(method, url, body, headers = {}) {
  const res = await fetch(url, { method, headers: { 'content-type': 'application/json', ...headers }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch { json = text; }
  return { status: res.status, body: json };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function createListing(overrides = {}) {
  const r = await http('POST', `${URLS.listings}/listings`, {
    employer_id: randomUUID(), employer_email: 'hiring@acme.test', title: 'Senior Backend Engineer',
    description: 'Node.js, Postgres, Kafka, distributed systems and gRPC services', category: 'engineering', country: 'US', city: 'Austin',
    ...overrides,
  });
  if (r.status !== 201) throw new Error('createListing ' + JSON.stringify(r));
  const p = await http('POST', `${URLS.listings}/listings/${r.body.id}/publish`);
  if (p.status !== 200) throw new Error('publish ' + JSON.stringify(p));
  return r.body.id;
}

async function uploadResume(applicantId, content = 'Backend engineer. Node.js, Postgres, Kafka, gRPC, TypeScript.') {
  const r = await http('POST', `${URLS.ingestion}/resumes`, { applicant_id: applicantId, filename: 'cv.txt', content });
  if (r.status !== 201) throw new Error('uploadResume ' + JSON.stringify(r));
  return r.body.resume_id;
}

const apply = (listingId, applicantId, resumeId, key = randomUUID(), email = 'a@seeker.test') =>
  http('POST', `${URLS.applications}/applications`, { applicant_id: applicantId, applicant_email: email, listing_id: listingId, resume_id: resumeId }, { 'idempotency-key': key });

async function waitStatus(appId, statuses, timeoutMs = 30000) {
  const t0 = Date.now();
  for (;;) {
    const r = await http('GET', `${URLS.applications}/applications/${appId}`);
    if (statuses.includes(r.body.status)) return r.body;
    if (Date.now() - t0 > timeoutMs) throw new Error(`timeout waiting for ${statuses}; last ${JSON.stringify(r.body)}`);
    await sleep(100);
  }
}

module.exports = { URLS, db, http, sleep, createListing, uploadResume, apply, waitStatus, randomUUID };
