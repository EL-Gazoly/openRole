import { makePool } from '../shared/db';
import { runConsumer, stats } from '../shared/consumer';
import { makeKafka, envelope } from '../shared/kafka';
import { serveHttp, HttpError, uuidRe } from '../shared/http';
import { loadService, grpcClient, callUnary } from '../shared/grpc';
import { preflight } from '../shared/lifecycle';
import { log, injectHeaders, counter } from '../shared/obs';

const rankingFallbacks = counter('search_ranking_fallbacks_total', 'Searches returned unranked because matching failed or timed out');

const pool = makePool('search_db', 20);
const MATCHING_ADDR = process.env.MATCHING_ADDR ?? 'localhost:5104';

async function main() {
  await preflight();
  await runConsumer({
    service: 'search',
    group: 'search-indexer',
    topic: 'listing.published',
    pool,
    handler: async ({ client, event }) => {
      const p = event.payload;
      await client.query(
        `INSERT INTO search_documents (listing_id, title, category, country, city, seniority, published_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7)
         ON CONFLICT (listing_id) DO UPDATE SET title = EXCLUDED.title, category = EXCLUDED.category,
           country = EXCLUDED.country, city = EXCLUDED.city, seniority = EXCLUDED.seniority`,
        [p.listing_id, p.title, p.category, p.country, p.city, p.seniority, p.published_at],
      );
    },
  });

  await runConsumer({
    service: 'search',
    group: 'search-view-counter',
    topic: 'job.viewed',
    pool,
    handler: async ({ client, event }) => {
      await client.query('UPDATE search_documents SET view_count = view_count + 1 WHERE listing_id = $1', [event.payload.listing_id]);
    },
  });

  // view events are best effort: acks=1, no outbox, a lost view only skews a counter
  const viewProducer = makeKafka('search-views').producer();
  await viewProducer.connect();

  const matching = grpcClient(loadService('matching.proto', 'openrole.matching', 'Matching'), MATCHING_ADDR);

  serveHttp(4102, [
    ['GET', /^\/stats$/, async () => ({ status: 200, body: stats })],
    [
      'GET',
      /^\/search$/,
      async ({ url }) => {
        const q = url.searchParams.get('q');
        const country = url.searchParams.get('country');
        const applicant = url.searchParams.get('applicant_id');
        const limit = Math.min(Number(url.searchParams.get('limit') ?? 20), 100);
        const args: unknown[] = [];
        const where: string[] = [];
        if (q) {
          args.push(q);
          where.push(`tsv @@ websearch_to_tsquery('english', $${args.length})`);
        }
        if (country) {
          args.push(country.toUpperCase());
          where.push(`country = $${args.length}`);
        }
        args.push(limit);
        const { rows } = await pool.query(
          `SELECT listing_id, title, category, country, city, view_count FROM search_documents
           ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY published_at DESC LIMIT $${args.length}`,
          args,
        );
        let ranked = false;
        if (applicant && uuidRe.test(applicant) && rows.length) {
          try {
            const res = await callUnary<any>(matching, 'ScoreListings', { applicant_id: applicant, listing_ids: rows.map((r) => r.listing_id) }, 500);
            if (res.has_profile) {
              const score = new Map<string, number>(res.scores.map((s: any) => [s.listing_id, s.score]));
              for (const r of rows) r.match_score = score.get(r.listing_id) ?? 0;
              rows.sort((a, b) => b.match_score - a.match_score);
              ranked = true;
            }
          } catch (e) {
            // matching is down or slow: return the unranked page instead of failing the search
            rankingFallbacks.inc();
            log.warn('matching call failed, returning unranked results', { error: (e as Error).message });
          }
        }
        return { status: 200, body: { ranked, results: rows } };
      },
    ],
    [
      'POST',
      /^\/views$/,
      async ({ body }) => {
        if (!body?.listing_id || !uuidRe.test(body.listing_id)) throw new HttpError(400, 'listing_id required');
        const ev = envelope('job.viewed', { listing_id: body.listing_id, viewer_id: body.viewer_id ?? null });
        await viewProducer.send({ topic: 'job.viewed', acks: 1, messages: [{ key: body.listing_id, value: JSON.stringify(ev), headers: injectHeaders({}) }] });
        return { status: 202, body: { ok: true } };
      },
    ],
  ]);
  log.info('search up', { ports: 'http 4102' });
}

main().catch((e) => {
  log.error('fatal', e, { where: 'startup' });
  process.exit(1);
});
