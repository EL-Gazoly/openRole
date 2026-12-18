import type { Metadata } from 'next';
import Link from 'next/link';
import { Suspense } from 'react';
import { searchListings, SITE_URL } from '@/lib/api';
import { jsonLd } from '@/lib/seo';

type SearchParams = { q?: string; category?: string; country?: string; seniority?: string };

const categories = ['engineering', 'design', 'product', 'data', 'marketing', 'sales', 'support', 'operations'];
const seniorities = ['junior', 'mid', 'senior', 'lead'];

export async function generateMetadata({ searchParams }: { searchParams: Promise<SearchParams> }): Promise<Metadata> {
  const f = await searchParams;
  const qs = new URLSearchParams();
  for (const key of ['category', 'country', 'seniority'] as const) {
    if (f[key]) qs.set(key, f[key]);
  }
  const canonical = `${SITE_URL}/${qs.size ? `?${qs}` : ''}`;
  return {
    title: 'Openrole: tech jobs',
    description: 'Browse open engineering, design, product and data roles.',
    alternates: { canonical },
    robots: f.q ? { index: false, follow: true } : undefined,
  };
}

export default function Home({ searchParams }: { searchParams: Promise<SearchParams> }) {
  return (
    <Suspense fallback={<p className="p-10">Loading jobs...</p>}>
      <Browse searchParams={searchParams} />
    </Suspense>
  );
}

async function Browse({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const filters = await searchParams;
  const listings = await searchListings({ ...filters, limit: '30' });

  return (
    <main className="mx-auto max-w-3xl px-4 py-10">
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{
          __html: jsonLd({
            '@context': 'https://schema.org',
            '@type': 'WebSite',
            name: 'Openrole',
            url: SITE_URL,
            potentialAction: {
              '@type': 'SearchAction',
              target: `${SITE_URL}/?q={search_term_string}`,
              'query-input': 'required name=search_term_string',
            },
          }),
        }}
      />
      <h1 className="text-3xl font-semibold">Openrole</h1>
      <p className="mt-1 text-neutral-600">Browse open roles.</p>

      <form className="mt-6 flex flex-wrap gap-2">
        <input
          name="q"
          defaultValue={filters.q}
          placeholder="Search jobs"
          className="min-w-48 flex-1 rounded border px-3 py-2"
        />
        <select name="category" defaultValue={filters.category ?? ''} className="rounded border px-2 py-2">
          <option value="">All categories</option>
          {categories.map((c) => (
            <option key={c} value={c}>{c}</option>
          ))}
        </select>
        <select name="seniority" defaultValue={filters.seniority ?? ''} className="rounded border px-2 py-2">
          <option value="">Any level</option>
          {seniorities.map((s) => (
            <option key={s} value={s}>{s}</option>
          ))}
        </select>
        <button className="rounded bg-black px-4 py-2 text-white">Search</button>
      </form>

      <ul className="mt-8 divide-y">
        {listings.map((l) => (
          <li key={l.id} className="py-4">
            <Link href={`/jobs/${l.id}`} className="text-lg font-medium hover:underline">
              {l.title}
            </Link>
            <p className="text-sm text-neutral-600">
              {l.employer_name} · {l.city ?? l.country} · {l.seniority} · {l.remote_type}
            </p>
          </li>
        ))}
        {listings.length === 0 && <li className="py-4 text-neutral-500">No jobs match.</li>}
      </ul>
    </main>
  );
}
