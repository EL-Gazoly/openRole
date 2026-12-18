import { connection } from 'next/server';
import { SITE_URL } from '@/lib/api';
import { CACHE } from '@/lib/seo';

export async function GET() {
  await connection();
  const body = `User-agent: *\nAllow: /\nDisallow: /*?q=\nDisallow: /api/\n\nSitemap: ${SITE_URL}/sitemap.xml\n`;
  return new Response(body, { headers: { 'Content-Type': 'text/plain', 'Cache-Control': CACHE.robots } });
}
