import {
  Body, ConflictException, Controller, Get, Inject, NotFoundException, Param, Post, Query,
} from '@nestjs/common';
import { Pool } from 'pg';
import { PRIMARY, REPLICA } from '../db/db.module';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

@Controller('listings')
export class ListingsController {
  constructor(
    @Inject(PRIMARY) private readonly primary: Pool,
    @Inject(REPLICA) private readonly replica: Pool,
  ) {}
  @Get()
  async list(
    @Query('q') q?: string,
    @Query('category') category?: string,
    @Query('country') country?: string,
    @Query('seniority') seniority?: string,
    @Query('limit') limit = '20',
  ) {
    const params: unknown[] = [];
    const where = [`l.status = 'published'`];
    if (q) {
      params.push(q);
      where.push(`l.search_vector @@ websearch_to_tsquery('english', $${params.length})`);
    }
    if (category) {
      params.push(category);
      where.push(`c.slug = $${params.length}`);
    }
    if (country) {
      params.push(country.toUpperCase());
      where.push(`l.country = $${params.length}`);
    }
    if (seniority) {
      params.push(seniority);
      where.push(`l.seniority = $${params.length}::seniority`);
    }
    params.push(Math.min(Number(limit) || 20, 100));
    const { rows } = await this.replica.query(
      `SELECT l.id, l.title, l.slug, l.seniority, l.country, l.city, l.remote_type,
              l.published_at, e.name AS employer_name, e.slug AS employer_slug, c.slug AS category
         FROM listings l
         JOIN employers e ON e.id = l.employer_id
         JOIN categories c ON c.id = l.category_id
        WHERE ${where.join(' AND ')}
        ORDER BY l.published_at DESC
        LIMIT $${params.length}`,
      params,
    );
    return rows;
  }

  @Get(':id')
  async get(@Param('id') id: string) {
    if (!UUID.test(id)) throw new NotFoundException();
    const { rows } = await this.replica.query(
      `SELECT l.*, e.name AS employer_name, e.slug AS employer_slug,
              e.website AS employer_website, e.logo_url AS employer_logo, c.slug AS category
         FROM listings l JOIN employers e ON e.id = l.employer_id
         JOIN categories c ON c.id = l.category_id
        WHERE l.id = $1 AND l.status IN ('published', 'expired', 'closed')`,
      [id],
    );
    if (!rows[0]) throw new NotFoundException();
    return rows[0];
  }

  @Post()
  async create(
    @Body()
    b: {
      employerId: string; categoryId: number; createdBy: string; title: string; slug: string;
      description: string; seniority: string; country: string; city?: string;
    },
  ) {
    const client = await this.primary.connect();
    try {
      await client.query('BEGIN');
      const { rows } = await client.query(
        `INSERT INTO listings (employer_id, category_id, created_by, title, slug, description,
                               seniority, country, city, status)
         VALUES ($1,$2,$3,$4,$5,$6,$7::seniority,$8,$9,'pending_review')
         RETURNING id, status`,
        [b.employerId, b.categoryId, b.createdBy, b.title, b.slug, b.description,
         b.seniority, b.country, b.city ?? null],
      );
      await client.query(
        `INSERT INTO listing_slugs (employer_id, slug, listing_id) VALUES ($1, $2, $3)`,
        [b.employerId, b.slug, rows[0].id],
      );
      await client.query('COMMIT');
      return rows[0];
    } catch (err: any) {
      await client.query('ROLLBACK');
      if (err.code === '23505') throw new ConflictException('slug already used by this employer');
      throw err;
    } finally {
      client.release();
    }
  }
}
