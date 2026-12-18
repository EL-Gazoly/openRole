// Usage: node scripts/phase8/status-codes.js <baseUrl> <liveId> <expiredId> <closedId>
const [base, live, expired, closed] = process.argv.slice(2);
const cases = [
  ['published job', `/jobs/${live}`],
  ['expired job', `/jobs/${expired}`],
  ['closed job', `/jobs/${closed}`],
  ['unknown uuid', '/jobs/00000000-0000-0000-0000-000000000000'],
  ['malformed id', '/jobs/not-a-uuid'],
  ['unknown company', '/companies/no-such-company'],
  ['robots.txt', '/robots.txt'],
  ['sitemap index', '/sitemap.xml'],
];

(async () => {
  const out = [];
  for (const [name, path] of cases) {
    const res = await fetch(base + path);
    const body = await res.text();
    out.push({
      case: name,
      path,
      status: res.status,
      cacheControl: res.headers.get('cache-control'),
      canonical: /rel="canonical" href="([^"]+)"/.exec(body)?.[1] ?? null,
      jsonLd: body.includes('application/ld+json'),
      noindex: /name="robots" content="[^"]*noindex/.test(body),
    });
  }
  console.log(JSON.stringify({ base, results: out }, null, 2));
})();
