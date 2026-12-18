import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Suspense } from 'react';
import { getListing, SITE_URL } from '@/lib/api';
import { jobPosting, jsonLd, plainText } from '@/lib/seo';

type Props = { params: Promise<{ id: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { id } = await params;
  const listing = await getListing(id);
  if (!listing) return { title: 'Not found', robots: { index: false } };
  const where = listing.city ?? listing.country;
  const title = `${listing.title} at ${listing.employer_name} (${where})`;
  const description = plainText(listing.description);
  const url = `${SITE_URL}/jobs/${listing.id}`;
  return {
    title,
    description,
    alternates: { canonical: url },
    openGraph: { type: 'website', url, title, description, siteName: 'Openrole' },
    twitter: { card: 'summary', title, description },
  };
}

export default function JobPage({ params }: Props) {
  return (
    <Suspense fallback={<p className="p-10">Loading...</p>}>
      <Job params={params} />
    </Suspense>
  );
}

async function Job({ params }: Props) {
  const { id } = await params;
  const listing = await getListing(id);
  if (!listing) notFound();

  return (
    <main className="mx-auto max-w-3xl px-4 py-10">
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLd(jobPosting(listing)) }} />
      <Link href="/" className="text-sm text-neutral-600 hover:underline">All jobs</Link>
      <h1 className="mt-4 text-3xl font-semibold">{listing.title}</h1>
      <p className="mt-1 text-neutral-600">
        <Link href={`/companies/${listing.employer_slug}`} className="hover:underline">{listing.employer_name}</Link>
        {' · '}{listing.city ?? listing.country} · {listing.seniority} · {listing.remote_type}
      </p>
      {listing.salary_min && listing.salary_max && (
        <p className="mt-4">${listing.salary_min.toLocaleString()} – ${listing.salary_max.toLocaleString()} per year</p>
      )}
      <p className="mt-6 whitespace-pre-line">{listing.description}</p>
    </main>
  );
}
