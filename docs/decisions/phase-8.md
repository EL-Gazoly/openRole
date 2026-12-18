# Phase 8: edge and SEO

## Contract

Written before any code. Everything below is what the public site must do.

### URLs and status codes

| URL | Condition | Status | Notes |
| --- | --- | --- | --- |
| `/` | any query | 200 | Canonical is `/` plus only the filters that change the content (`q`, `category`, `seniority`, `country`) in a fixed order. Pagination is not offered yet |
| `/jobs/{uuid}` | listing `published` and not past `expires_at` | 200 | Full page, `JobPosting` JSON-LD, self-referencing canonical |
| `/jobs/{uuid}` | status `expired` or `closed`, or `published` past `expires_at` | 410 | Gone page, `noindex`, no JSON-LD |
| `/jobs/{uuid}` | unknown id, malformed id, or a status that was never public (`draft`, `pending_review`, `changes_requested`, `rejected`) | 404 | Same body for all, so an id probe cannot tell a draft from a missing row |
| `/companies/{slug}` | employer exists | 200 | Employer facts plus its published listings, `Organization` JSON-LD |
| `/companies/{slug}` | no such employer | 404 | |
| `/robots.txt` | | 200 | Allows everything except filtered search URLs with free-text `q`, points at the sitemap index |
| `/sitemap.xml` | | 200 | Sitemap index |
| `/sitemaps/jobs/{n}.xml` | page `n` exists | 200 | At most 50,000 URLs per file (the protocol limit), ordered by `published_at` then id so pages stay stable |
| `/sitemaps/jobs/{n}.xml` | page `n` is empty | 404 | |
| `/sitemaps/companies.xml` | | 200 | |

The 404 and 410 must be real HTTP statuses, not a `noindex` tag on a 200. Under Next 16 with `cacheComponents`, `notFound()` inside `<Suspense>` runs after the shell is sent, so the status is already 200. The status is therefore decided in `proxy.ts`, before rendering, from one cheap API call (`GET /listings/:id/status`).

Expired listings return 410 rather than 404 because the page did exist and was removed on purpose. Google treats both as removal; 410 is slightly faster to drop and is the honest signal.

### Structured data

`JobPosting` on every 200 job page: `title`, `description`, `datePosted`, `validThrough` (from `expires_at`), `hiringOrganization` (name, `sameAs`, `logo`), `jobLocation` (country, locality), `jobLocationType: TELECOMMUTE` plus `applicantLocationRequirements` for remote roles, `baseSalary` when both bounds exist (USD, per year, since multi-currency is out of scope), `identifier`, `directApply: false` until one-click apply exists on the page. Company pages carry `Organization`. The home page carries `WebSite`.

### Caching and headers

| Response | `Cache-Control` sent to the CDN |
| --- | --- |
| 200 job page | `public, s-maxage=300, stale-while-revalidate=3600` |
| 410 job page | `public, s-maxage=3600` |
| 404 | `public, s-maxage=60` |
| 200 home and company pages | `public, s-maxage=60, stale-while-revalidate=600` |
| sitemaps | `public, s-maxage=3600, stale-while-revalidate=86400` |
| `robots.txt` | `public, s-maxage=86400` |

Browsers get `max-age=0` so a user never holds a stale copy; only the CDN does. Every response carries `X-Content-Type-Options: nosniff` and a `Referrer-Policy`. Search with a free-text `q` is not cached at the edge: unbounded key space, near-zero hit rate.

Staleness budget: a job that closes can still be served as 200 from the edge for at most `s-maxage` (5 minutes) plus the revalidation window. That is acceptable for a job board and is written down in the log below. A purge hook is out of scope until there is a real CDN to purge.

### Measurement

- Status codes for the five cases above, before and after.
- Origin versus edge latency and cache hit ratio for job pages under a Zipf-shaped request mix.
- Lighthouse (lab) for the home page and a job page, before and after.
- A real-user vitals beacon exists (`/api/vitals`), but it only receives lab traffic here, so it is not reported as a result.

## What was built

- API: `GET /listings/:id/status` (live, gone or 404), `GET /employers/:slug`, `GET /sitemap/listings` (page count), `GET /sitemap/listings/:page`, `GET /sitemap/companies`. A malformed id now returns 404 instead of a Postgres error.
- Web: `src/proxy.ts` (status and cache headers), job page with metadata, canonical and `JobPosting`, company pages, `robots.txt`, sitemap index with 50,000-URL job pages, `/gone` (410), a vitals beacon.
- Edge: `docker-compose.edge.yml` and `deploy/edge/nginx.conf` (nginx cache), plus Cloudflare cache rules in `infra/terraform/cloudflare/main.tf`.
- Scripts: `scripts/phase8/status-codes.js`, `scripts/phase8/edge-load.js`.

## Deviations from the plan

- **No real Cloudflare.** There is no account or domain. The edge is nginx in Docker with `proxy_cache`, honouring `s-maxage` and `stale-while-revalidate`. The Cloudflare rules in Terraform pass `terraform validate` and `fmt` but were never planned or applied. Cloudflare differs: it does not cache HTML unless a cache rule says so, it has many points of presence with separate caches, and a purge API. None of that was tested.
- **No Search Console.** The structured data was not run through Google's Rich Results test (needs a public URL). I checked the JSON-LD by reading it against the schema.org and Google field lists, not by validator.
- **SSR with cached data, not ISR.** There are 168,679 live listings; `generateStaticParams` over all of them is not sensible, and under `cacheComponents` an ISR-style route is a prerendered shell plus streamed content anyway. Details below.
- **Core Web Vitals are lab numbers only.** Lighthouse on localhost. The beacon is implemented but only my own test traffic ever reaches it.

## Decisions

**1. Status codes come from `proxy.ts`, not from the page.** Under Next 16 with `cacheComponents` the shell is sent before request-time work, so `notFound()` in the page arrives after a 200 was committed (documented behaviour; Phase 1 hit it). Options: (a) wrap the page in an uncached existence check outside `<Suspense>`, which the build rejects; (b) `generateStaticParams` for every id, impossible at this size; (c) check in the proxy and return the response there. I took (c). Cost: one primary-key lookup on the replica per request that reaches the origin. At the edge that is once per TTL per page, not once per visitor. Consistency: the status check is live, so the origin never serves a closed listing as 200; only the edge can, for the TTL.

**2. 410 for expired and closed, 404 for the rest.** Drafts and pending listings return the same 404 as missing ids, so ids cannot be probed.

**3. Cache versus recompute.** Two layers, with different jobs.
- Edge (`s-maxage=300`, `stale-while-revalidate=3600`): removes the origin from the hot path. Measured below: 98.8 percent hit ratio on a Zipf mix.
- `'use cache'` on `getListing` (`revalidate: 300`): deduplicates the metadata and page fetch within one render and absorbs misses, so an edge miss does not always reach Postgres.
- Not cached: the status check, so a closure is visible at the origin immediately; search with `q`, because the key space is unbounded and the hit ratio would be near zero; the home page is cached for 60 s only because it lists new jobs.
- Recompute is cheap here (one indexed lookup plus a render, about 70 ms at 20 concurrent requests), which is why 300 s is a staleness choice, not a performance necessity. At 10x traffic the edge absorbs it; at 10x data the sitemap `OFFSET` query (0.7 s for page 4 of 4) would need a keyset cursor, and the 50,000-URL files would be generated by a job, not per request.
- Invalidation: none. A closed job stays at 200 on the edge for up to 5 minutes (measured: the origin returned 410 while the edge returned 200 until its cache was cleared). A purge call on close is the fix once a real CDN exists. For a job board I accept five minutes.

**4. `htmlLimitedBots: /.*/`.** Next streams `generateMetadata` output into `<body>` for ordinary user agents and only blocks for a list of simple bots. A shared HTML cache keyed on URL would then serve whichever variant arrived first to everyone, so a link-preview bot could receive HTML with no tags in `<head>`. Matching every user agent makes the response identical for all and puts `<title>`, description and canonical in `<head>`. Lighthouse showed the problem before the change: SEO fell from 100 to 91 on the new pages (meta description failed) and went back to 100 after. Cost: the response waits for metadata, which is a cache hit.

**5. Sitemap as an index of 50,000-URL files from route handlers.** The built-in `sitemap.ts` convention would work, but route handlers give control over the status and `Cache-Control` of each file. 168,679 live listings make four job files.

**6. Search filters.** Canonical keeps `category`, `country` and `seniority` and drops `q`; pages with `q` are `noindex, follow` and not cached. `robots.txt` also disallows `?q=`. Blocking in robots.txt stops crawling but a blocked URL can still be indexed from links; the `noindex` covers that, but only if the page is fetched, so there is a small conflict I left in place.

## Results

Raw files are in `docs/benchmarks/phase-8-*`. All localhost, one machine, the Next server and Postgres sharing a 4 GB Docker VM and a laptop.

**Status codes** (`phase-8-baseline.txt` versus `phase-8-status-after.json`):

| Case | Before | After |
| --- | --- | --- |
| published job | 200 | 200, canonical, `JobPosting` |
| expired job | 200 | 410 |
| closed job | 200 | 410 |
| unknown uuid | 200 | 404 |
| malformed id | 200 | 404 |
| `/robots.txt`, `/sitemap.xml` | 404 | 200 |

The same eight results came back through the edge (`phase-8-status-edge.json`).

**Origin versus edge**, Zipf (s = 1.1) over 1,000 job pages, 20 concurrent clients, 20 s each, edge started cold:

| | requests | req/s | p50 | p95 | p99 | cache |
| --- | --- | --- | --- | --- | --- | --- |
| Origin (Next + API + replica) | 5,140 | 256 | 70.6 ms | 125.2 ms | 192.6 ms | none |
| Edge (nginx cache) | 81,112 | 4,055 | 3.8 ms | 8.0 ms | 40.3 ms | 1,000 miss, 80,112 hit (98.8 %) |

The plan's target was p95 under 200 ms at 200 req/s, mostly cached. Both runs meet it, the origin by a small margin only because the load generator is light; the edge by a wide one. Honest caveats: nginx on loopback has no network latency, the 1,000-id set is small, and the first run on a cold origin included Next warm-up.

**Lighthouse** (v12.8.2, mobile emulation, headless Chrome, one run each, `phase-8-lighthouse.json`):

| Page | Perf | SEO | FCP | LCP | TBT | CLS |
| --- | --- | --- | --- | --- | --- | --- |
| job, old build | 98 | 100 | 1,694 ms | 2,221 ms | 19 ms | 0 |
| job, new, origin | 98 | 100 | 763 ms | 2,345 ms | 13 ms | 0 |
| job, new, edge | 100 | 100 | 769 ms | 1,819 ms | 10 ms | 0 |
| home, old build | 99 | 100 | 757 ms | 2,177 ms | 16 ms | 0 |
| home, new, edge | 98 | 100 | 760 ms | 2,420 ms | 11 ms | 0 |

Lighthouse was already near 100 before, so this phase did not move performance scores much and I will not claim it did. The old job page's FCP of 1.7 s was the "Loading..." fallback; the new one renders content in the first response. Lighthouse SEO scored the old build 100 even though it served 200 for missing pages and had no canonical or structured data: its audits do not check those, which is why the status-code table above is the real SEO result. Single runs vary by a few hundred ms of LCP; the home page LCP difference (2,177 versus 2,420) is within that noise.

**Staleness** (`phase-8-staleness.txt`): after closing a cached listing, the origin returned 410 and the edge kept returning 200 (`HIT`) until the cache was cleared, then 410.

## What changes at 10x

- Hit ratio drops as the long tail grows; Zipf with 1.4 million listings keeps the head cached but each distinct id is one miss. Edge hit ratio on a real site is something to measure, not assume from this run.
- The sitemap needs a keyset cursor and pre-generated files.
- Crawl rate: Googlebot hitting uncached long-tail pages goes to the origin; the status check and the page are two API calls and a render per hit.
- A purge on close or expiry replaces the 5-minute staleness window.

## Not done or not verified

- No real CDN, no purge, no Search Console, no Rich Results validation.
- The `Vitals` beacon is not aggregated or alerted on. Phase 9 owns that.
- The expiry sweep that moves `published` to `expired` is not in the app; the API treats a past `expires_at` as gone anyway.
- Intermediate commit `dfed8e6` imports `lib/seo.ts` before the commit that adds it, so it does not build alone; the later commit fixes it.
