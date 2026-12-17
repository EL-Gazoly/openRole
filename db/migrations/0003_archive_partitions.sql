BEGIN;

CREATE SCHEMA IF NOT EXISTS archive;

CREATE FUNCTION archive_old_partitions(parent regclass, retention_months int)
RETURNS SETOF text LANGUAGE plpgsql AS $$
DECLARE
  cutoff date := (date_trunc('month', now()) - make_interval(months => retention_months))::date;
  part record;
BEGIN
  FOR part IN
    SELECT c.relname
    FROM pg_inherits i
    JOIN pg_class c ON c.oid = i.inhrelid
    WHERE i.inhparent = parent
      AND c.relname ~ '_[0-9]{4}_[0-9]{2}$'
      AND to_date(right(c.relname, 7), 'YYYY_MM') < cutoff
    ORDER BY c.relname
  LOOP
    EXECUTE format('ALTER TABLE %s DETACH PARTITION %I', parent::text, part.relname);
    EXECUTE format('ALTER TABLE %I SET SCHEMA archive', part.relname);
    RETURN NEXT part.relname;
  END LOOP;
END;
$$;

COMMIT;
