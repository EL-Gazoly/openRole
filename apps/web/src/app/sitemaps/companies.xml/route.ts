import { apiJson, SITE_URL } from '@/lib/api';
import { CACHE } from '@/lib/seo';

export async function GET() {
  const rows = (await apiJson<{ slug: string; lastmod: string }[]>('/sitemap/companies')) ?? [];
  const body = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${rows
    .map((r) => `<url><loc>${SITE_URL}/companies/${r.slug}</loc><lastmod>${new Date(r.lastmod).toISOString()}</lastmod></url>`)
    .join('\n')}\n</urlset>\n`;
  return new Response(body, { headers: { 'Content-Type': 'application/xml', 'Cache-Control': CACHE.sitemap } });
}
