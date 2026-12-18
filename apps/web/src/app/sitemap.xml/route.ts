import { apiJson, SITE_URL } from '@/lib/api';
import { CACHE } from '@/lib/seo';

export async function GET() {
  const info = await apiJson<{ pages: number }>('/sitemap/listings');
  const pages = info?.pages ?? 0;
  const urls = [
    ...Array.from({ length: pages }, (_, i) => `${SITE_URL}/sitemaps/jobs/${i + 1}.xml`),
    `${SITE_URL}/sitemaps/companies.xml`,
  ];
  const body = `<?xml version="1.0" encoding="UTF-8"?>\n<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls
    .map((u) => `<sitemap><loc>${u}</loc></sitemap>`)
    .join('\n')}\n</sitemapindex>\n`;
  return new Response(body, { headers: { 'Content-Type': 'application/xml', 'Cache-Control': CACHE.sitemap } });
}
