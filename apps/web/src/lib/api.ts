import { cacheLife } from 'next/cache';

export const API_URL = process.env.API_URL ?? 'http://localhost:4000';
export const SITE_URL = (process.env.SITE_URL ?? 'http://localhost:3000').replace(/\/$/, '');

export type Listing = {
  id: string;
  title: string;
  slug: string;
  seniority: string;
  country: string;
  city: string | null;
  remote_type: string;
  published_at: string;
  employer_name: string;
  employer_slug: string;
  category: string;
};

export type ListingDetail = Listing & {
  description: string;
  status: string;
  salary_min: number | null;
  salary_max: number | null;
  expires_at: string | null;
  employment_type: string;
  employer_website: string | null;
  employer_logo: string | null;
};

export type Employer = {
  id: string;
  slug: string;
  name: string;
  website: string | null;
  description: string | null;
  logo_url: string | null;
  location: string | null;
  listings: Listing[];
};

export async function searchListings(params: Record<string, string | undefined>) {
  const qs = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value) qs.set(key, value);
  }
  const res = await fetch(`${API_URL}/listings?${qs}`, { cache: 'no-store' });
  if (!res.ok) throw new Error(`listings request failed: ${res.status}`);
  return (await res.json()) as Listing[];
}

export async function getListing(id: string) {
  'use cache';
  cacheLife({ stale: 60, revalidate: 300, expire: 3600 });
  const res = await fetch(`${API_URL}/listings/${id}`, { cache: 'no-store' });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`listing request failed: ${res.status}`);
  return (await res.json()) as ListingDetail;
}

export async function getEmployer(slug: string) {
  const res = await fetch(`${API_URL}/employers/${encodeURIComponent(slug)}`, { cache: 'no-store' });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`employer request failed: ${res.status}`);
  return (await res.json()) as Employer;
}

export async function apiJson<T>(path: string): Promise<T | null> {
  const res = await fetch(`${API_URL}${path}`, { cache: 'no-store' });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`${path} failed: ${res.status}`);
  return (await res.json()) as T;
}
