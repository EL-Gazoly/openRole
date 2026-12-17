CREATE TABLE listing_vectors (
  listing_id uuid PRIMARY KEY,
  vec        real[] NOT NULL
);

CREATE TABLE resume_vectors (
  resume_id    uuid PRIMARY KEY,
  applicant_id uuid NOT NULL,
  vec          real[] NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX resume_vectors_applicant_idx ON resume_vectors (applicant_id, created_at DESC);

CREATE TABLE application_scores (
  application_id uuid PRIMARY KEY,
  listing_id     uuid NOT NULL,
  score          double precision NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now()
);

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

