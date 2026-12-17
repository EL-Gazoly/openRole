\timing on

INSERT INTO users (email, password_hash, role, full_name)
SELECT 'seeker' || n || '@openrole.test', 'not-a-real-hash', 'job_seeker', 'Seeker ' || n
FROM generate_series(1, 20000) n;

INSERT INTO resumes (user_id, storage_key, filename, mime_type, size_bytes, is_default, parse_status)
SELECT id, 'seed/' || id, 'resume.pdf', 'application/pdf', 100000, true, 'parsed'
FROM users WHERE email LIKE 'seeker%@openrole.test';

INSERT INTO employers (slug, name, description, location, created_by)
SELECT 'bulk-company-' || n, 'Bulk Company ' || n, 'Generated employer ' || n,
       (ARRAY['Cairo', 'Berlin', 'London', 'Dubai', 'Remote'])[1 + n % 5],
       u.id
FROM generate_series(1, 1950) n
JOIN users u ON u.email = 'employer' || (1 + n % 50) || '@openrole.test';

CREATE TEMP TABLE seed_employers AS
SELECT id, created_by, row_number() OVER (ORDER BY slug) - 1 AS idx
FROM employers WHERE slug LIKE 'bulk-company-%';

INSERT INTO listings (employer_id, category_id, created_by, title, slug, description,
                      seniority, employment_type, remote_type, country, city,
                      salary_min, salary_max, status, published_at, expires_at, created_at)
SELECT e.id,
       1 + n % 8,
       e.created_by,
       (ARRAY['Senior', 'Junior', 'Lead', 'Staff', 'Principal'])[1 + n % 5] || ' '
         || (ARRAY['Backend', 'Frontend', 'Data', 'Design', 'Product', 'Sales', 'Support', 'Ops'])[1 + n % 8]
         || ' ' || (ARRAY['Engineer', 'Specialist', 'Manager', 'Analyst'])[1 + n % 4],
       'bulk-' || n,
       'Position ' || n || '. ' || md5(n::text) || ' ' || md5((n * 3)::text)
         || ' You will work with a small team on real customer problems.',
       (ARRAY['junior', 'mid', 'senior', 'lead'])[1 + n % 4]::seniority,
       'full_time',
       (ARRAY['onsite', 'hybrid', 'remote'])[1 + n % 3]::remote_type,
       (ARRAY['EG', 'DE', 'GB', 'AE', 'US'])[1 + n % 5],
       (ARRAY['Cairo', 'Berlin', 'London', 'Dubai', 'Austin'])[1 + n % 5],
       30000 + (n % 10) * 5000,
       60000 + (n % 10) * 8000,
       CASE WHEN n % 540 < 45 THEN 'published'::listing_status
            WHEN n % 17 = 0 THEN 'closed'::listing_status
            ELSE 'expired'::listing_status END,
       now() - (n % 540) * interval '1 day' - (n % 24) * interval '1 hour' + interval '1 day',
       now() - (n % 540) * interval '1 day' - (n % 24) * interval '1 hour' + interval '46 days',
       now() - (n % 540) * interval '1 day' - (n % 24) * interval '1 hour'
FROM generate_series(1, 2000000) n
JOIN seed_employers e ON e.idx = n % 1950;

CREATE TEMP TABLE seed_seekers AS
SELECT u.id AS user_id, r.id AS resume_id, row_number() OVER (ORDER BY u.email) - 1 AS idx
FROM users u JOIN resumes r ON r.user_id = u.id
WHERE u.email LIKE 'seeker%@openrole.test';

INSERT INTO applications (listing_id, applicant_id, resume_id, status, idempotency_key, created_at, updated_at)
SELECT l.id, s.user_id, s.resume_id,
       (ARRAY['submitted', 'in_review', 'shortlisted', 'rejected', 'hired'])[1 + l.rn % 5]::application_status,
       l.id::text,
       l.created_at + interval '2 hours',
       l.created_at + interval '2 hours'
FROM (
  SELECT id, created_at, row_number() OVER (ORDER BY id) AS rn
  FROM listings WHERE slug LIKE 'bulk-%'
) l
JOIN seed_seekers s ON s.idx = l.rn % 20000;

ANALYZE;
