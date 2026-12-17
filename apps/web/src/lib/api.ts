const API_URL = process.env.API_URL ?? 'http://localhost:4000';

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
  const res = await fetch(`${API_URL}/listings/${id}`, { cache: 'no-store' });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`listing request failed: ${res.status}`);
  return (await res.json()) as ListingDetail;
}
