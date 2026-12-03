-- Task 1.1 identity: principals, users, roles, principal_roles, sessions.
-- Copied exactly from docs/SCHEMA.md ("1.1 identity"). Needs pgcrypto and citext from 0.4.
-- A user is a principal: type is 'user' now and 'service' later.
CREATE TABLE principals (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  type         text NOT NULL CHECK (type IN ('user', 'service')),
  display_name text NOT NULL,
  active       boolean NOT NULL DEFAULT true,
  created_at   timestamptz NOT NULL DEFAULT now(),
  disabled_at  timestamptz
);

CREATE TABLE users (
  principal_id  uuid PRIMARY KEY REFERENCES principals (id),
  email         citext NOT NULL UNIQUE,
  password_hash text NOT NULL,
  last_login_at timestamptz
);

CREATE TABLE roles (
  key         text PRIMARY KEY,
  description text NOT NULL
);
INSERT INTO roles (key, description) VALUES
  ('level1', 'Logs cases and sees only their own'),
  ('level2', 'Triages every case and sees suggestions'),
  ('admin',  'Reserved: user management and reports (no admin pages in the 3-hour build)');

CREATE TABLE principal_roles (
  principal_id uuid NOT NULL REFERENCES principals (id),
  role_key     text NOT NULL REFERENCES roles (key),
  granted_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (principal_id, role_key)
);

-- Server-side sessions. Store a hash of the session id, never the id itself.
-- A may adapt this table to the session library chosen in 1.3; nothing else depends on it.
CREATE TABLE sessions (
  id_hash      text PRIMARY KEY,
  principal_id uuid NOT NULL REFERENCES principals (id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  expires_at   timestamptz NOT NULL,
  user_agent   text
);
CREATE INDEX sessions_expires_at_idx ON sessions (expires_at);
CREATE INDEX sessions_principal_id_idx ON sessions (principal_id);
