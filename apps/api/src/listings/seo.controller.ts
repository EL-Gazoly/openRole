import { Controller, Get, Inject, NotFoundException, Param, ParseIntPipe, Query } from '@nestjs/common';
import { Pool } from 'pg';
import { REPLICA } from '../db/db.module';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const SITEMAP_PAGE_SIZE = 50000;

const LIVE = `l.status = 'published' AND (l.expires_at IS NULL OR l.expires_at > now())`;

@Controller()
export class SeoController {
  constructor(@Inject(REPLICA) private readonly replica: Pool) {}

  @Get('listings/:id/status')
  async listingStatus(@Param('id') id: string) {
    if (!UUID.test(id)) throw new NotFoundException();
    const { rows } = await this.replica.query(
      `SELECT CASE
                WHEN status = 'published' AND (expires_at IS NULL OR expires_at > now()) THEN 'live'
                WHEN status IN ('published', 'expired', 'closed') THEN 'gone'
              END AS state
         FROM listings WHERE id = $1`,
      [id],
    );
    if (!rows[0]?.state) throw new NotFoundException();
    return { state: rows[0].state };
  }

  @Get('sitemap/listings')
  async sitemapPages() {
    const { rows } = await this.replica.query(`SELECT count(*)::int AS n FROM listings l WHERE ${LIVE}`);
    return { pages: Math.ceil(rows[0].n / SITEMAP_PAGE_SIZE), total: rows[0].n };
  }

  @Get('sitemap/listings/:page')
  async sitemapPage(@Param('page', ParseIntPipe) page: number) {
    if (page < 1) throw new NotFoundException();
    const { rows } = await this.replica.query(
      `SELECT l.id, l.updated_at AS lastmod
         FROM listings l
        WHERE ${LIVE}
        ORDER BY l.published_at, l.id
        OFFSET $1 LIMIT $2`,
      [(page - 1) * SITEMAP_PAGE_SIZE, SITEMAP_PAGE_SIZE],
    );
    if (rows.length === 0) throw new NotFoundException();
    return rows;
  }

  @Get('sitemap/companies')
  async sitemapCompanies() {
    const { rows } = await this.replica.query(
      `SELECT e.slug, e.updated_at AS lastmod
         FROM employers e
        WHERE EXISTS (SELECT 1 FROM listings l WHERE l.employer_id = e.id AND ${LIVE})
        ORDER BY e.slug`,
    );
    return rows;
  }

  @Get('employers/:slug')
  async employer(@Param('slug') slug: string, @Query('limit') limit = '50') {
    const { rows } = await this.replica.query(
      `SELECT id, slug, name, website, description, logo_url, location FROM employers WHERE slug = $1`,
      [slug],
    );
    if (!rows[0]) throw new NotFoundException();
    const listings = await this.replica.query(
      `SELECT l.id, l.title, l.slug, l.seniority, l.country, l.city, l.remote_type, l.published_at,
              e.name AS employer_name, e.slug AS employer_slug, c.slug AS category
         FROM listings l
         JOIN employers e ON e.id = l.employer_id
         JOIN categories c ON c.id = l.category_id
        WHERE l.employer_id = $1 AND ${LIVE}
        ORDER BY l.published_at DESC
        LIMIT $2`,
      [rows[0].id, Math.min(Number(limit) || 50, 100)],
    );
    return { ...rows[0], listings: listings.rows };
  }
}
