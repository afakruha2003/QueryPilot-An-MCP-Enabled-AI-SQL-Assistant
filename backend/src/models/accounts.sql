CREATE SCHEMA IF NOT EXISTS app;

CREATE TABLE IF NOT EXISTS app.accounts (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  username text NOT NULL UNIQUE,
  full_name text NOT NULL,
  password_hash text NOT NULL,
  recovery_email text,
  role text NOT NULL CHECK (role IN ('admin', 'employee')),
  last_sign_in timestamptz
);

CREATE TABLE IF NOT EXISTS app.sessions (
  token_hash text PRIMARY KEY,
  account_id bigint NOT NULL REFERENCES app.accounts(id) ON DELETE CASCADE,
  last_activity timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE app.sessions ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now();
CREATE INDEX IF NOT EXISTS sessions_account_idx ON app.sessions(account_id);
CREATE INDEX IF NOT EXISTS sessions_activity_idx ON app.sessions(last_activity);
CREATE INDEX IF NOT EXISTS sessions_created_at_idx ON app.sessions(created_at);

-- Keep immutable actor and target references after account deletion.
CREATE TABLE IF NOT EXISTS app.audit_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  actor_id bigint NOT NULL,
  actor_username text NOT NULL,
  action text NOT NULL,
  target_type text NOT NULL,
  target_id text NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  old_values jsonb,
  new_values jsonb
);

CREATE UNIQUE INDEX IF NOT EXISTS admin_recovery_email_idx
  ON app.accounts (lower(recovery_email))
  WHERE role = 'admin' AND recovery_email IS NOT NULL;

CREATE TABLE IF NOT EXISTS app.password_recovery (
  account_id bigint PRIMARY KEY REFERENCES app.accounts(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL
);
