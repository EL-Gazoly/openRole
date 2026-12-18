import { apiJson, SITE_URL } from '@/lib/api';
import { CACHE } from '@/lib/seo';

export async function GET(_req: Request, { params }: { params: Promise<{ page: string }> }) {
  const { page } = await params;
  const n = Number(page.replace(/\.xml$/, ''));
  if (!Number.isInteger(n) || n < 1) return new Response('not found', { status: 404, headers: { 'Cache-Control': CACHE.missing } });
  const rows = await apiJson<{ id: string; lastmod: string }[]>(`/sitemap/listings/${n}`);
  if (!rows) return new Response('not found', { status: 404, headers: { 'Cache-Control': CACHE.missing } });
  const body = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${rows
    .map((r) => `<url><loc>${SITE_URL}/jobs/${r.id}</loc><lastmod>${new Date(r.lastmod).toISOString()}</lastmod></url>`)
    .join('\n')}\n</urlset>\n`;
  return new Response(body, { headers: { 'Content-Type': 'application/xml', 'Cache-Control': CACHE.sitemap } });
}
