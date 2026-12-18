import Link from 'next/link';

export const metadata = { title: 'Not found', robots: { index: false, follow: false } };

export default function NotFound() {
  return (
    <main className="mx-auto max-w-3xl px-4 py-10">
      <h1 className="text-3xl font-semibold">Page not found</h1>
      <p className="mt-2 text-neutral-600">There is nothing at this address.</p>
      <Link href="/" className="mt-4 inline-block underline">Browse open roles</Link>
    </main>
  );
}
