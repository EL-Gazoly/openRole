CREATE TABLE job_alerts (
  id        uuid PRIMARY KEY,
  email     text NOT NULL,
  query     text,
  country   char(2),
  category  text,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- stands in for the email provider; dedupe_key makes a send idempotent
CREATE TABLE emails (
  id         bigserial PRIMARY KEY,
  dedupe_key text NOT NULL UNIQUE,
  to_email   text NOT NULL,
  kind       text NOT NULL,
  subject    text NOT NULL,
  sent_at    timestamptz NOT NULL DEFAULT now()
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

