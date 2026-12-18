CREATE TABLE compensated_applications (
  application_id uuid PRIMARY KEY,
  compensated_at timestamptz NOT NULL DEFAULT now()
);
