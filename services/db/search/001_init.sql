CREATE TABLE search_documents (
  listing_id   uuid PRIMARY KEY,
  title        text NOT NULL,
  category     text NOT NULL,
  country      char(2) NOT NULL,
  city         text,
  seniority    text,
  published_at timestamptz NOT NULL,
  view_count   bigint NOT NULL DEFAULT 0,
  tsv          tsvector GENERATED ALWAYS AS (
    setweight(to_tsvector('english', title), 'A') ||
    setweight(to_tsvector('english', coalesce(city, '')), 'B')
  ) STORED
);
CREATE INDEX search_documents_tsv_idx ON search_documents USING gin (tsv);
CREATE INDEX search_documents_published_idx ON search_documents (published_at DESC);

CREATE TABLE inbox (
  consumer_group text NOT NULL,
  event_id       uuid NOT NULL,
  processed_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (consumer_group, event_id)
);

