CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE listing_embeddings (
  listing_id uuid PRIMARY KEY,
  title      text NOT NULL,
  body       text NOT NULL,
  model      text NOT NULL,
  embedding  vector(768) NOT NULL,
  tsv        tsvector GENERATED ALWAYS AS (
    setweight(to_tsvector('english', title), 'A') || setweight(to_tsvector('english', body), 'B')
  ) STORED,
  indexed_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX listing_embeddings_tsv_idx ON listing_embeddings USING gin (tsv);
CREATE INDEX listing_embeddings_hnsw_idx ON listing_embeddings USING hnsw (embedding vector_cosine_ops) WITH (m = 16, ef_construction = 64);
