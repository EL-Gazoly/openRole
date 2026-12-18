import { NextResponse, type NextRequest } from 'next/server';
import { API_URL } from '@/lib/api';
import { CACHE } from '@/lib/seo';

const JOB = /^\/jobs\/([^/]+)$/;
const COMPANY = /^\/companies\/([^/]+)$/;

function withCache(res: NextResponse, value: string) {
  res.headers.set('Cache-Control', value);
  return res;
}

const NOT_FOUND_HTML = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Page not found | Openrole</title>
<meta name="robots" content="noindex, nofollow"><meta name="viewport" content="width=device-width, initial-scale=1"></head>
<body style="font-family:system-ui;max-width:48rem;margin:2.5rem auto;padding:0 1rem">
<h1>Page not found</h1><p>There is nothing at this address.</p><p><a href="/">Browse open roles</a></p></body></html>`;

function notFound() {
  return new NextResponse(NOT_FOUND_HTML, {
    status: 404,
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': CACHE.missing },
  });
}

async function state(path: string): Promise<number> {
  const res = await fetch(`${API_URL}${path}`, { cache: 'no-store' });
  return res.status === 200 ? 200 : res.status === 404 ? 404 : 502;
}

export async function proxy(req: NextRequest) {
  const { pathname, searchParams } = req.nextUrl;

  const job = JOB.exec(pathname);
  if (job) {
    const res = await fetch(`${API_URL}/listings/${encodeURIComponent(job[1])}/status`, { cache: 'no-store' });
    if (res.status === 404) return notFound();
    if (!res.ok) return new NextResponse('upstream error', { status: 502, headers: { 'Cache-Control': CACHE.none } });
    const { state: s } = (await res.json()) as { state: 'live' | 'gone' };
    if (s === 'gone') return withCache(NextResponse.rewrite(new URL('/gone', req.url)), CACHE.gone);
    return withCache(NextResponse.next(), CACHE.job);
  }

  const company = COMPANY.exec(pathname);
  if (company) {
    const code = await state(`/employers/${encodeURIComponent(company[1])}?limit=1`);
    if (code === 404) return notFound();
    if (code !== 200) return new NextResponse('upstream error', { status: 502, headers: { 'Cache-Control': CACHE.none } });
    return withCache(NextResponse.next(), CACHE.page);
  }

  if (pathname === '/') {
    return withCache(NextResponse.next(), searchParams.has('q') ? CACHE.none : CACHE.page);
  }
  return NextResponse.next();
}

export const config = {
  matcher: ['/', '/jobs/:id', '/companies/:slug'],
};
