# Phase 8 interview summary: edge and SEO

I wrote the contract first: which URLs exist, which status each returns, what structured data and headers they carry. The Phase 1 bug drove it. Under Next 16 with `cacheComponents` the page shell is sent before request-time code runs, so `notFound()` inside `<Suspense>` returns 200. Search engines then see soft 404s. I moved the decision into `proxy.ts`: one primary-key lookup on the replica says live, gone or missing, and the proxy answers 404 or 410 before rendering. Expired and closed listings get 410; drafts and unknown ids get the same 404 so ids cannot be probed.

Job pages carry a canonical URL, metadata and `JobPosting` JSON-LD; there are company pages, `robots.txt` and a sitemap index of 50,000-URL files, four of them for 168,679 live listings.

Caching has two layers. The edge holds job pages for five minutes with stale-while-revalidate; Next caches the listing fetch. The status check is never cached. Free-text search is not cached either, since its key space is unbounded. I used nginx as a stand-in for Cloudflare because I have no account or domain. On a Zipf mix over 1,000 pages the edge gave a 98.8 percent hit ratio, p95 8 ms and about 4,000 requests per second, against p95 125 ms and 256 per second at the origin. The Cloudflare rules are validated by Terraform, never applied.

Two things I did not expect. Next streams metadata into the body for ordinary browsers, so a shared HTML cache could serve a link-preview bot a page with no tags in `<head>`; Lighthouse SEO dropped from 100 to 91 until I sent metadata in the head for every user agent. And Lighthouse already scored the old build 100 despite its 200-on-missing bug, so scores are weak evidence; the status table is the real result.

Costs I accepted: a closed job can stay at 200 on the edge for five minutes (measured), no purge, no Rich Results validation, lab vitals only.
