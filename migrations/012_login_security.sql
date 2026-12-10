-- Login hardening: durable account lockout and exactly two logins (one Director, one Ads Manager).
--
-- failed_login_count counts consecutive wrong passwords (reset on success). At 5 the account is locked
-- (locked_at set) until an administrator runs `npm run user -- unlock --email ...`.
ALTER TABLE users ADD COLUMN IF NOT EXISTS failed_login_count INT NOT NULL DEFAULT 0 CHECK (failed_login_count >= 0);
ALTER TABLE users ADD COLUMN IF NOT EXISTS locked_at TIMESTAMPTZ;

-- At most one active account per role. Deactivated rows may stay for audit history.
DO $$
DECLARE r RECORD;
BEGIN
  FOR r IN SELECT role, count(*) AS n FROM users WHERE is_active GROUP BY role HAVING count(*) > 1 LOOP
    RAISE EXCEPTION 'Found % active % accounts; this app allows one Director and one Ads Manager. Deactivate the extras with: npm run user -- deactivate --email <email>', r.n, r.role;
  END LOOP;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS users_one_active_per_role ON users (role) WHERE is_active;
