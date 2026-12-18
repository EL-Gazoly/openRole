import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Suspense } from 'react';
import { getEmployer, SITE_URL } from '@/lib/api';
import { jsonLd, organization, plainText } from '@/lib/seo';

type Props = { params: Promise<{ slug: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params;
  const employer = await getEmployer(slug);
  if (!employer) return { title: 'Not found', robots: { index: false } };
  const title = `Jobs at ${employer.name}`;
  const description = plainText(employer.description ?? `Open roles at ${employer.name}.`);
  return {
    title,
    description,
    alternates: { canonical: `${SITE_URL}/companies/${employer.slug}` },
    openGraph: { type: 'website', title, description, siteName: 'Openrole' },
  };
}

export default function CompanyPage({ params }: Props) {
  return (
    <Suspense fallback={<p className="p-10">Loading...</p>}>
      <Company params={params} />
    </Suspense>
  );
}

async function Company({ params }: Props) {
  const { slug } = await params;
  const employer = await getEmployer(slug);
  if (!employer) notFound();

  return (
    <main className="mx-auto max-w-3xl px-4 py-10">
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLd(organization(employer)) }} />
      <Link href="/" className="text-sm text-neutral-600 hover:underline">All jobs</Link>
      <h1 className="mt-4 text-3xl font-semibold">{employer.name}</h1>
      {employer.location && <p className="mt-1 text-neutral-600">{employer.location}</p>}
      {employer.description && <p className="mt-4">{employer.description}</p>}
      <h2 className="mt-8 text-xl font-semibold">Open roles</h2>
      <ul className="mt-2 divide-y">
        {employer.listings.map((l) => (
          <li key={l.id} className="py-3">
            <Link href={`/jobs/${l.id}`} className="font-medium hover:underline">{l.title}</Link>
            <p className="text-sm text-neutral-600">{l.city ?? l.country} · {l.seniority} · {l.remote_type}</p>
          </li>
        ))}
        {employer.listings.length === 0 && <li className="py-3 text-neutral-500">No open roles right now.</li>}
      </ul>
    </main>
  );
}
