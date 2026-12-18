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
