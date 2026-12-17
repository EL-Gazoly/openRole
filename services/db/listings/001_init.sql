CREATE TABLE listings (
  id             uuid PRIMARY KEY,
  employer_id    uuid NOT NULL,
  employer_email text NOT NULL,
  title          text NOT NULL,
  description    text NOT NULL,
  category       text NOT NULL,
  country        char(2) NOT NULL,
  city           text,
  seniority      text NOT NULL DEFAULT 'mid',
  status         text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'closed')),
  published_at   timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX listings_employer_idx ON listings (employer_id);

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

