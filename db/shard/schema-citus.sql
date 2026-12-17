CREATE EXTENSION IF NOT EXISTS citus;

CREATE TABLE categories (
  id   smallint PRIMARY KEY,
  slug text NOT NULL,
  name text NOT NULL
);

CREATE TABLE employers (
  id         uuid PRIMARY KEY,
  slug       text NOT NULL,
  name       text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE listings (
  id           uuid NOT NULL,
  employer_id  uuid NOT NULL,
  category_id  smallint NOT NULL,
  title        text NOT NULL,
  seniority    text NOT NULL,
  country      char(2) NOT NULL,
  status       text NOT NULL,
  published_at timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (employer_id, id)
);

CREATE TABLE applications (
  id           uuid NOT NULL,
  employer_id  uuid NOT NULL,
  listing_id   uuid NOT NULL,
  applicant_id uuid NOT NULL,
  status       text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (employer_id, id),
  UNIQUE (employer_id, listing_id, applicant_id)
);

SELECT create_reference_table('categories');
SELECT create_distributed_table('employers', 'id');
SELECT create_distributed_table('listings', 'employer_id', colocate_with => 'employers');
SELECT create_distributed_table('applications', 'employer_id', colocate_with => 'employers');

CREATE INDEX listings_employer_idx ON listings (employer_id, created_at DESC);
CREATE INDEX listings_published_idx ON listings (published_at DESC) WHERE status = 'published';
CREATE INDEX listings_category_idx ON listings (category_id) WHERE status = 'published';
CREATE INDEX applications_listing_idx ON applications (listing_id);
CREATE INDEX applications_applicant_idx ON applications (applicant_id, created_at DESC);
