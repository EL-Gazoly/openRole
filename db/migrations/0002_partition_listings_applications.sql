BEGIN;

CREATE FUNCTION ensure_month_partitions(parent regclass, from_month date, to_month date)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  m date := date_trunc('month', from_month)::date;
BEGIN
  WHILE m <= to_month LOOP
    EXECUTE format(
      'CREATE TABLE IF NOT EXISTS %I PARTITION OF %s FOR VALUES FROM (%L) TO (%L)',
      parent::text || '_' || to_char(m, 'YYYY_MM'), parent::text, m, (m + interval '1 month')::date
    );
    m := (m + interval '1 month')::date;
  END LOOP;
END;
$$;

-- listings

ALTER TABLE application_status_events DROP CONSTRAINT application_status_events_application_id_fkey;
ALTER TABLE applications DROP CONSTRAINT applications_listing_id_fkey;
ALTER TABLE saved_jobs DROP CONSTRAINT saved_jobs_listing_id_fkey;
ALTER TABLE listing_moderation_events DROP CONSTRAINT listing_moderation_events_listing_id_fkey;

ALTER TABLE listings RENAME TO listings_old;
ALTER TABLE listings_old RENAME CONSTRAINT listings_pkey TO listings_old_pkey;
ALTER TABLE listings_old RENAME CONSTRAINT listings_employer_id_slug_key TO listings_old_employer_id_slug_key;
DROP TRIGGER listings_updated_at ON listings_old;
DROP INDEX listings_published_idx, listings_category_published_idx, listings_country_city_published_idx,
           listings_seniority_published_idx, listings_search_idx, listings_employer_idx,
           listings_review_queue_idx, listings_expiry_idx;

CREATE TABLE listings (
  id              uuid NOT NULL DEFAULT gen_random_uuid(),
  employer_id     uuid NOT NULL REFERENCES employers(id),
  category_id     smallint NOT NULL REFERENCES categories(id),
  created_by      uuid NOT NULL REFERENCES users(id),
  title           text NOT NULL,
  slug            text NOT NULL CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  description     text NOT NULL,
  seniority       seniority NOT NULL,
  employment_type employment_type NOT NULL DEFAULT 'full_time',
  remote_type     remote_type NOT NULL DEFAULT 'onsite',
  country         char(2) NOT NULL,
  city            text,
  salary_min      integer CHECK (salary_min >= 0),
  salary_max      integer CHECK (salary_max >= 0),
  status          listing_status NOT NULL DEFAULT 'draft',
  published_at    timestamptz,
  expires_at      timestamptz,
  closed_at       timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  search_vector   tsvector GENERATED ALWAYS AS (
    setweight(to_tsvector('english', coalesce(title, '')), 'A') ||
    setweight(to_tsvector('english', coalesce(city, '')), 'B') ||
    setweight(to_tsvector('english', coalesce(description, '')), 'C')
  ) STORED,
  PRIMARY KEY (id, created_at),
  CHECK (salary_max IS NULL OR salary_min IS NULL OR salary_min <= salary_max),
  CHECK (status <> 'published' OR (published_at IS NOT NULL AND expires_at IS NOT NULL))
) PARTITION BY RANGE (created_at);

CREATE TABLE listings_default PARTITION OF listings DEFAULT;

SELECT ensure_month_partitions(
  'listings',
  (SELECT min(created_at) FROM listings_old)::date,
  (current_date + interval '3 months')::date
);

-- A unique (employer_id, slug) index cannot live on the partitioned table because it
-- would have to include created_at, so uniqueness moves to a small registry table.
CREATE TABLE listing_slugs (
  employer_id uuid NOT NULL REFERENCES employers(id),
  slug        text NOT NULL,
  listing_id  uuid NOT NULL,
  PRIMARY KEY (employer_id, slug)
);
INSERT INTO listing_slugs SELECT employer_id, slug, id FROM listings_old;

INSERT INTO listings (id, employer_id, category_id, created_by, title, slug, description, seniority,
                      employment_type, remote_type, country, city, salary_min, salary_max, status,
                      published_at, expires_at, closed_at, created_at, updated_at)
SELECT id, employer_id, category_id, created_by, title, slug, description, seniority,
       employment_type, remote_type, country, city, salary_min, salary_max, status,
       published_at, expires_at, closed_at, created_at, updated_at
FROM listings_old;

CREATE INDEX listings_published_idx ON listings (published_at DESC) WHERE status = 'published';
CREATE INDEX listings_category_published_idx ON listings (category_id, published_at DESC) WHERE status = 'published';
CREATE INDEX listings_country_city_published_idx ON listings (country, city, published_at DESC) WHERE status = 'published';
CREATE INDEX listings_seniority_published_idx ON listings (seniority, published_at DESC) WHERE status = 'published';
CREATE INDEX listings_search_idx ON listings USING gin (search_vector);
CREATE INDEX listings_employer_idx ON listings (employer_id, status);
CREATE INDEX listings_review_queue_idx ON listings (updated_at) WHERE status = 'pending_review';
CREATE INDEX listings_expiry_idx ON listings (expires_at) WHERE status = 'published';
CREATE TRIGGER listings_updated_at BEFORE UPDATE ON listings
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

DROP TABLE listings_old;

-- applications

ALTER TABLE applications RENAME TO applications_old;
ALTER TABLE applications_old RENAME CONSTRAINT applications_pkey TO applications_old_pkey;
ALTER TABLE applications_old RENAME CONSTRAINT applications_listing_id_applicant_id_key TO applications_old_listing_applicant_key;
ALTER TABLE applications_old RENAME CONSTRAINT applications_applicant_id_idempotency_key_key TO applications_old_idempotency_key;
DROP TRIGGER applications_updated_at ON applications_old;
DROP INDEX applications_listing_status_idx, applications_applicant_idx;

CREATE TABLE applications (
  id              uuid NOT NULL DEFAULT gen_random_uuid(),
  listing_id      uuid NOT NULL,
  applicant_id    uuid NOT NULL REFERENCES users(id),
  resume_id       uuid NOT NULL REFERENCES resumes(id),
  cover_note      text,
  status          application_status NOT NULL DEFAULT 'submitted',
  idempotency_key text NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id, created_at)
) PARTITION BY RANGE (created_at);

CREATE TABLE applications_default PARTITION OF applications DEFAULT;

SELECT ensure_month_partitions(
  'applications',
  (SELECT min(created_at) FROM applications_old)::date,
  (current_date + interval '3 months')::date
);

-- Duplicate prevention and idempotency keys can no longer be unique constraints on
-- applications. This table carries them; the apply flow inserts here in the same
-- transaction as the application.
CREATE TABLE application_keys (
  listing_id      uuid NOT NULL,
  applicant_id    uuid NOT NULL REFERENCES users(id),
  idempotency_key text NOT NULL,
  application_id  uuid NOT NULL,
  PRIMARY KEY (listing_id, applicant_id),
  UNIQUE (applicant_id, idempotency_key)
);
INSERT INTO application_keys SELECT listing_id, applicant_id, idempotency_key, id FROM applications_old;

INSERT INTO applications (id, listing_id, applicant_id, resume_id, cover_note, status,
                          idempotency_key, created_at, updated_at)
SELECT id, listing_id, applicant_id, resume_id, cover_note, status,
       idempotency_key, created_at, updated_at
FROM applications_old;

CREATE INDEX applications_listing_status_idx ON applications (listing_id, status);
CREATE INDEX applications_applicant_idx ON applications (applicant_id, created_at DESC);
CREATE TRIGGER applications_updated_at BEFORE UPDATE ON applications
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

DROP TABLE applications_old;

COMMIT;

ANALYZE listings;
ANALYZE applications;
