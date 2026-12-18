import { SITE_URL, type ListingDetail, type Employer } from './api';

export function jsonLd(data: unknown) {
  return JSON.stringify(data).replace(/</g, '\\u003c');
}

const EMPLOYMENT: Record<string, string> = {
  full_time: 'FULL_TIME',
  part_time: 'PART_TIME',
  contract: 'CONTRACTOR',
  internship: 'INTERN',
};

export function jobPosting(l: ListingDetail) {
  const remote = l.remote_type === 'remote';
  return {
    '@context': 'https://schema.org',
    '@type': 'JobPosting',
    identifier: { '@type': 'PropertyValue', name: l.employer_name, value: l.id },
    title: l.title,
    description: l.description,
    datePosted: l.published_at,
    ...(l.expires_at && { validThrough: l.expires_at }),
    employmentType: EMPLOYMENT[l.employment_type],
    directApply: false,
    hiringOrganization: {
      '@type': 'Organization',
      name: l.employer_name,
      sameAs: l.employer_website ?? `${SITE_URL}/companies/${l.employer_slug}`,
      ...(l.employer_logo && { logo: l.employer_logo }),
    },
    jobLocation: {
      '@type': 'Place',
      address: {
        '@type': 'PostalAddress',
        addressCountry: l.country,
        ...(l.city && { addressLocality: l.city }),
      },
    },
    ...(remote && {
      jobLocationType: 'TELECOMMUTE',
      applicantLocationRequirements: { '@type': 'Country', name: l.country },
    }),
    ...(l.salary_min && l.salary_max && {
      baseSalary: {
        '@type': 'MonetaryAmount',
        currency: 'USD',
        value: { '@type': 'QuantitativeValue', minValue: l.salary_min, maxValue: l.salary_max, unitText: 'YEAR' },
      },
    }),
  };
}

export function organization(e: Employer) {
  return {
    '@context': 'https://schema.org',
    '@type': 'Organization',
    name: e.name,
    url: `${SITE_URL}/companies/${e.slug}`,
    ...(e.website && { sameAs: e.website }),
    ...(e.logo_url && { logo: e.logo_url }),
    ...(e.description && { description: e.description }),
  };
}

export function plainText(s: string, max = 155) {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

export const CACHE = {
  job: 'public, max-age=0, s-maxage=300, stale-while-revalidate=3600',
  gone: 'public, max-age=0, s-maxage=3600',
  missing: 'public, max-age=0, s-maxage=60',
  page: 'public, max-age=0, s-maxage=60, stale-while-revalidate=600',
  sitemap: 'public, max-age=0, s-maxage=3600, stale-while-revalidate=86400',
  robots: 'public, max-age=0, s-maxage=86400',
  none: 'private, no-store',
};
