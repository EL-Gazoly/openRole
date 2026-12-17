import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Suspense } from 'react';
import { getListing } from '@/lib/api';

export default function JobPage({ params }: { params: Promise<{ id: string }> }) {
  return (
    <Suspense fallback={<p className="p-10">Loading...</p>}>
      <Job params={params} />
    </Suspense>
  );
}

async function Job({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const listing = await getListing(id);
  if (!listing) notFound();

  const closed = listing.status !== 'published';

  return (
    <main className="mx-auto max-w-3xl px-4 py-10">
      <Link href="/" className="text-sm text-neutral-600 hover:underline">All jobs</Link>
      <h1 className="mt-4 text-3xl font-semibold">{listing.title}</h1>
      <p className="mt-1 text-neutral-600">
        {listing.employer_name} · {listing.city ?? listing.country} · {listing.seniority} · {listing.remote_type}
      </p>
      {closed && (
        <p className="mt-4 rounded bg-amber-100 px-3 py-2 text-amber-900">This listing is no longer open.</p>
      )}
      {listing.salary_min && listing.salary_max && (
        <p className="mt-4">${listing.salary_min.toLocaleString()} – ${listing.salary_max.toLocaleString()} per year</p>
      )}
      <p className="mt-6 whitespace-pre-line">{listing.description}</p>
    </main>
  );
}
