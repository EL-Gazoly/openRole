INSERT INTO categories (slug, name) VALUES
  ('engineering', 'Engineering'),
  ('design', 'Design'),
  ('product', 'Product'),
  ('data', 'Data'),
  ('marketing', 'Marketing'),
  ('sales', 'Sales'),
  ('support', 'Customer Support'),
  ('operations', 'Operations')
ON CONFLICT (slug) DO NOTHING;

INSERT INTO users (email, password_hash, role, full_name)
VALUES ('admin@openrole.test', 'not-a-real-hash', 'admin', 'Admin');

INSERT INTO users (email, password_hash, role, full_name)
SELECT 'employer' || n || '@openrole.test', 'not-a-real-hash', 'employer', 'Employer ' || n
FROM generate_series(1, 50) n;

INSERT INTO employers (slug, name, description, location, created_by)
SELECT 'company-' || n, 'Company ' || n, 'Demo company number ' || n,
       (ARRAY['Cairo', 'Berlin', 'London', 'Dubai', 'Remote'])[1 + n % 5],
       u.id
FROM generate_series(1, 50) n
JOIN users u ON u.email = 'employer' || n || '@openrole.test';

INSERT INTO listings (employer_id, category_id, created_by, title, slug, description,
                      seniority, employment_type, remote_type, country, city,
                      salary_min, salary_max, status, published_at, expires_at)
SELECT e.id,
       c.id,
       e.created_by,
       (ARRAY['Senior', 'Junior', 'Lead', 'Staff'])[1 + n % 4] || ' ' || c.name || ' Specialist',
       'role-' || n,
       'We are hiring for our ' || c.name || ' team. You will work with a small group on '
         || 'real customer problems. Experience with modern tooling is a plus.',
       (ARRAY['junior', 'mid', 'senior', 'lead'])[1 + n % 4]::seniority,
       'full_time',
       (ARRAY['onsite', 'hybrid', 'remote'])[1 + n % 3]::remote_type,
       (ARRAY['EG', 'DE', 'GB', 'AE'])[1 + n % 4],
       (ARRAY['Cairo', 'Berlin', 'London', 'Dubai'])[1 + n % 4],
       30000 + (n % 10) * 5000,
       60000 + (n % 10) * 8000,
       'published',
       now() - (n % 30) * interval '1 day',
       now() + interval '30 days'
FROM generate_series(1, 2000) n
JOIN employers e ON e.slug = 'company-' || (1 + n % 50)
JOIN categories c ON c.id = 1 + n % 8;
