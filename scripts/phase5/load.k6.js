import http from 'k6/http';
import { check } from 'k6';

const M = Number(__ENV.MULT || 1);
const DURATION = __ENV.DURATION || '60s';
const HOST = __ENV.HOST || 'host.docker.internal';
const U = (port) => `http://${HOST}:${port}`;
const json = { headers: { 'content-type': 'application/json' } };

// expected traffic (assumption, see docs/decisions/phase-5.md): 5 applies/s, 50 job views/s, 10 searches/s
const arrival = (rate, exec) => ({
  executor: 'constant-arrival-rate', rate: Math.round(rate * M), timeUnit: '1s', duration: DURATION,
  preAllocatedVUs: 40, maxVUs: 300, exec,
});

export const options = {
  scenarios: {
    apply: arrival(5, 'applyFlow'),
    views: arrival(50, 'viewFlow'),
    search: arrival(10, 'searchFlow'),
  },
  thresholds: { 'http_req_failed{scenario:apply}': ['rate<0.01'] },
};

const uuid = () => 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
  const r = (Math.random() * 16) | 0;
  return (c === 'x' ? r : (r & 3) | 8).toString(16);
});

export function setup() {
  const ids = [];
  for (let i = 0; i < 20; i++) {
    const r = http.post(`${U(4101)}/listings`, JSON.stringify({
      employer_id: uuid(), employer_email: `hr${i}@load.test`, title: `Backend Engineer ${i}`,
      description: 'Node.js Postgres Kafka gRPC distributed systems', category: 'engineering', country: 'US', city: 'Austin',
    }), json);
    const id = r.json('id');
    http.post(`${U(4101)}/listings/${id}/publish`);
    ids.push(id);
  }
  return { ids };
}

export function applyFlow(data) {
  const applicant = uuid();
  const listing = data.ids[Math.floor(Math.random() * data.ids.length)];
  const rs = http.post(`${U(4105)}/resumes`, JSON.stringify({ applicant_id: applicant, filename: 'cv.txt', content: 'Backend engineer with Node.js, Postgres, Kafka and gRPC experience.' }), json);
  if (!check(rs, { 'resume 201': (r) => r.status === 201 })) return;
  const ra = http.post(`${U(4103)}/applications`, JSON.stringify({
    applicant_id: applicant, applicant_email: 'seeker@load.test', listing_id: listing, resume_id: rs.json('resume_id'),
  }), { headers: { 'content-type': 'application/json', 'idempotency-key': uuid() } });
  check(ra, { 'apply 202': (r) => r.status === 202 });
}

export function viewFlow(data) {
  const listing = data.ids[Math.floor(Math.random() * data.ids.length)];
  const r = http.post(`${U(4102)}/views`, JSON.stringify({ listing_id: listing }), json);
  check(r, { 'view 202': (x) => x.status === 202 });
}

export function searchFlow() {
  const r = http.get(`${U(4102)}/search?q=backend&applicant_id=${uuid()}`);
  check(r, { 'search 200': (x) => x.status === 200 });
}
