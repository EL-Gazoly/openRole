CREATE TABLE applications (
  id              uuid PRIMARY KEY,
  listing_id      uuid NOT NULL,
  applicant_id    uuid NOT NULL,
  applicant_email text NOT NULL,
  employer_email  text NOT NULL,
  listing_title   text NOT NULL,
  resume_id       uuid NOT NULL,
  cover_note      text,
  status          text NOT NULL DEFAULT 'pending'
                  CHECK (status IN ('pending', 'parsed', 'embedded', 'scored', 'submitted', 'failed')),
  score           double precision,
  idempotency_key text NOT NULL,
  step_deadline   timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX applications_listing_idx ON applications (listing_id, status);
CREATE INDEX applications_open_idx ON applications (step_deadline) WHERE status NOT IN ('submitted', 'failed');

-- duplicate guard from Phase 2: written in the same transaction as the application
CREATE TABLE application_keys (
  listing_id      uuid NOT NULL,
  applicant_id    uuid NOT NULL,
  idempotency_key text NOT NULL,
  application_id  uuid NOT NULL,
  PRIMARY KEY (listing_id, applicant_id),
  UNIQUE (applicant_id, idempotency_key)
);

CREATE TABLE idempotency_keys (
  applicant_id    uuid NOT NULL,
  idempotency_key text NOT NULL,
  request_hash    text NOT NULL,
  application_id  uuid,
  PRIMARY KEY (applicant_id, idempotency_key)
);

CREATE TABLE saga_log (
  id             bigserial PRIMARY KEY,
  application_id uuid NOT NULL,
  step           text NOT NULL,
  detail         text,
  at             timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX saga_log_app_idx ON saga_log (application_id, id);

CREATE TABLE inbox (
  consumer_group text NOT NULL,
  event_id       uuid NOT NULL,
  processed_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (consumer_group, event_id)
);

CREATE TABLE outbox (
  seq        bigserial PRIMARY KEY,
  id         uuid NOT NULL UNIQUE,
  topic      text NOT NULL,
  key        text NOT NULL,
  type       text NOT NULL,
  payload    jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  sent_at    timestamptz
);
CREATE INDEX outbox_unsent_idx ON outbox (seq) WHERE sent_at IS NULL;

