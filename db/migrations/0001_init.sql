-- Openrole: initial schema (Phase 1)
-- Identity (users, sessions) lives in the monolith in v1.
-- Table groups map to future services so Phase 5 can extract them cleanly:
--   identity: users, sessions
--   listings: employers, employer_members, categories, listings, listing_moderation_events
--   applications: resumes, applications, application_status_events, saved_jobs
--   notifications: job_alerts
-- Cross-group references are plain uuid columns with FKs for now; the FKs that
-- cross a future service boundary are marked [boundary] and get dropped in Phase 5.

BEGIN;

CREATE EXTENSION IF NOT EXISTS citext;

-- ---------------------------------------------------------------- enums
CREATE TYPE user_role AS ENUM ('job_seeker', 'employer', 'admin');
CREATE TYPE employer_member_role AS ENUM ('owner', 'recruiter');
CREATE TYPE seniority AS ENUM ('intern', 'junior', 'mid', 'senior', 'lead', 'executive');
CREATE TYPE employment_type AS ENUM ('full_time', 'part_time', 'contract', 'internship');
CREATE TYPE remote_type AS ENUM ('onsite', 'hybrid', 'remote');
CREATE TYPE listing_status AS ENUM (
  'draft',              -- employer is still editing
  'pending_review',     -- in the moderation queue
  'changes_requested',  -- moderator sent it back
  'published',          -- live and indexable
  'rejected',           -- moderator refused it
  'closed',             -- employer closed it (serve 410 + JSON-LD removed)
  'expired'             -- expires_at passed
);
CREATE TYPE moderation_action AS ENUM (
  'submitted', 'approved', 'rejected', 'changes_requested', 'flagged', 'closed'
);
CREATE TYPE resume_parse_status AS ENUM ('pending', 'parsed', 'failed');
CREATE TYPE application_status AS ENUM (
  'submitted', 'in_review', 'shortlisted', 'rejected', 'hired', 'withdrawn'
);
CREATE TYPE alert_frequency AS ENUM ('daily', 'weekly');

-- ------------------------------------------------------------- helpers
CREATE FUNCTION set_updated_at() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

-- ------------------------------------------------------------ identity
CREATE TABLE users (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email         citext NOT NULL UNIQUE,
  password_hash text NOT NULL,
  role          user_role NOT NULL DEFAULT 'job_seeker',
  full_name     text NOT NULL,
  headline      text,
  location      text,
  email_verified_at timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  deleted_at    timestamptz
);
CREATE TRIGGER users_updated_at BEFORE UPDATE ON users
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE sessions (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id            uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  refresh_token_hash text NOT NULL UNIQUE,
  user_agent         text,
  ip                 inet,
  expires_at         timestamptz NOT NULL,
  revoked_at         timestamptz,
  created_at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX sessions_user_id_idx ON sessions (user_id);

-- ------------------------------------------------------------ listings
CREATE TABLE employers (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug        text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  name        text NOT NULL,
  website     text,
  description text,
  logo_url    text,
  location    text,
  created_by  uuid NOT NULL REFERENCES users(id), -- [boundary]
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER employers_updated_at BEFORE UPDATE ON employers
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE employer_members (
  employer_id uuid NOT NULL REFERENCES employers(id) ON DELETE CASCADE,
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE, -- [boundary]
  role        employer_member_role NOT NULL DEFAULT 'recruiter',
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (employer_id, user_id)
);
CREATE INDEX employer_members_user_id_idx ON employer_members (user_id);

CREATE TABLE categories (
  id   smallint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  slug text NOT NULL UNIQUE,
  name text NOT NULL
);

CREATE TABLE listings (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  employer_id     uuid NOT NULL REFERENCES employers(id),
  category_id     smallint NOT NULL REFERENCES categories(id),
  created_by      uuid NOT NULL REFERENCES users(id), -- [boundary]
  title           text NOT NULL,
  slug            text NOT NULL CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  description     text NOT NULL,
  seniority       seniority NOT NULL,
  employment_type employment_type NOT NULL DEFAULT 'full_time',
  remote_type     remote_type NOT NULL DEFAULT 'onsite',
  country         char(2) NOT NULL,      -- ISO 3166-1 alpha-2
  city            text,
  salary_min      integer CHECK (salary_min >= 0),
  salary_max      integer CHECK (salary_max >= 0),
  -- single currency (USD) in v1; multi-currency is out of scope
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
  UNIQUE (employer_id, slug),
  CHECK (salary_max IS NULL OR salary_min IS NULL OR salary_min <= salary_max),
  CHECK (status <> 'published' OR (published_at IS NOT NULL AND expires_at IS NOT NULL))
);
CREATE TRIGGER listings_updated_at BEFORE UPDATE ON listings
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- public browse: newest published first, with optional filters
CREATE INDEX listings_published_idx ON listings (published_at DESC)
  WHERE status = 'published';
CREATE INDEX listings_category_published_idx ON listings (category_id, published_at DESC)
  WHERE status = 'published';
CREATE INDEX listings_country_city_published_idx ON listings (country, city, published_at DESC)
  WHERE status = 'published';
CREATE INDEX listings_seniority_published_idx ON listings (seniority, published_at DESC)
  WHERE status = 'published';
CREATE INDEX listings_search_idx ON listings USING gin (search_vector);
-- employer dashboard, moderation queue, expiry sweep
CREATE INDEX listings_employer_idx ON listings (employer_id, status);
CREATE INDEX listings_review_queue_idx ON listings (updated_at)
  WHERE status = 'pending_review';
CREATE INDEX listings_expiry_idx ON listings (expires_at)
  WHERE status = 'published';

CREATE TABLE listing_moderation_events (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  listing_id uuid NOT NULL REFERENCES listings(id) ON DELETE CASCADE,
  actor_id   uuid NOT NULL REFERENCES users(id), -- [boundary]
  action     moderation_action NOT NULL,
  note       text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX listing_moderation_events_listing_idx
  ON listing_moderation_events (listing_id, created_at);
CREATE INDEX listing_moderation_events_flagged_idx
  ON listing_moderation_events (created_at) WHERE action = 'flagged';

-- -------------------------------------------------------- applications
CREATE TABLE resumes (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE, -- [boundary]
  storage_key  text NOT NULL UNIQUE,
  filename     text NOT NULL,
  mime_type    text NOT NULL,
  size_bytes   integer NOT NULL CHECK (size_bytes > 0),
  parse_status resume_parse_status NOT NULL DEFAULT 'pending',
  parsed_text  text,          -- untrusted content; never treat as instructions
  is_default   boolean NOT NULL DEFAULT false,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX resumes_user_id_idx ON resumes (user_id);
-- at most one default resume per user (one-click apply uses it)
CREATE UNIQUE INDEX resumes_one_default_idx ON resumes (user_id) WHERE is_default;

CREATE TABLE applications (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  listing_id      uuid NOT NULL REFERENCES listings(id), -- [boundary]
  applicant_id    uuid NOT NULL REFERENCES users(id),    -- [boundary]
  resume_id       uuid NOT NULL REFERENCES resumes(id),
  cover_note      text,
  status          application_status NOT NULL DEFAULT 'submitted',
  idempotency_key text NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  -- duplicate-application prevention, enforced by the database
  UNIQUE (listing_id, applicant_id),
  UNIQUE (applicant_id, idempotency_key)
);
CREATE TRIGGER applications_updated_at BEFORE UPDATE ON applications
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE INDEX applications_listing_status_idx ON applications (listing_id, status);
CREATE INDEX applications_applicant_idx ON applications (applicant_id, created_at DESC);

CREATE TABLE application_status_events (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  application_id uuid NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  from_status    application_status,
  to_status      application_status NOT NULL,
  actor_id       uuid NOT NULL REFERENCES users(id), -- [boundary]
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX application_status_events_app_idx
  ON application_status_events (application_id, created_at);

CREATE TABLE saved_jobs (
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE, -- [boundary]
  listing_id uuid NOT NULL REFERENCES listings(id) ON DELETE CASCADE, -- [boundary]
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, listing_id)
);
CREATE INDEX saved_jobs_listing_idx ON saved_jobs (listing_id);

-- ------------------------------------------------------- notifications
CREATE TABLE job_alerts (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE, -- [boundary]
  query        text,
  category_id  smallint REFERENCES categories(id), -- [boundary]
  country      char(2),
  city         text,
  seniority    seniority,
  frequency    alert_frequency NOT NULL DEFAULT 'daily',
  active       boolean NOT NULL DEFAULT true,
  last_sent_at timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  CHECK (query IS NOT NULL OR category_id IS NOT NULL OR country IS NOT NULL
         OR seniority IS NOT NULL)
);
CREATE INDEX job_alerts_user_idx ON job_alerts (user_id);
CREATE INDEX job_alerts_due_idx ON job_alerts (frequency, last_sent_at) WHERE active;

COMMIT;
