CREATE TABLE categories (
  id   smallint PRIMARY KEY,
  slug text NOT NULL,
  name text NOT NULL
);

CREATE TABLE employers (
  id         uuid PRIMARY KEY,
  slug       text NOT NULL UNIQUE,
  name       text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE listings (
  id           uuid PRIMARY KEY,
  employer_id  uuid NOT NULL REFERENCES employers(id),
  category_id  smallint NOT NULL,
  title        text NOT NULL,
  seniority    text NOT NULL,
  country      char(2) NOT NULL,
  status       text NOT NULL,
  published_at timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE applications (
  id           uuid PRIMARY KEY,
  employer_id  uuid NOT NULL,
  listing_id   uuid NOT NULL REFERENCES listings(id),
  applicant_id uuid NOT NULL,
  status       text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (listing_id, applicant_id)
);

CREATE INDEX listings_employer_idx ON listings (employer_id, created_at DESC);
CREATE INDEX listings_published_idx ON listings (published_at DESC) WHERE status = 'published';
CREATE INDEX listings_category_idx ON listings (category_id) WHERE status = 'published';
CREATE INDEX applications_listing_idx ON applications (listing_id);
CREATE INDEX applications_applicant_idx ON applications (applicant_id, created_at DESC);
