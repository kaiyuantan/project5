# Triago: database schema and permissions (the contract)

**Status: APPROVED by both people (task 0.2).** Changes need both people, in the same pull request as the code.

This is the single source of truth for table names, columns and permission names. Anyone (or any agent) creating a migration **copies the SQL below exactly**. Do not invent tables, columns or permission names. If the schema must change, change this file in the same pull request and get the other person to approve it before merging. Adding a column nobody else uses is fine; renaming or removing anything is not, unless both agree.

## Conventions
- Table and column names: `snake_case`, tables plural (`cases`).
- Ids: `uuid` with `DEFAULT gen_random_uuid()`. Times: `timestamptz`. Text: `text`, not `varchar`.
- Email: `citext` (case-insensitive). Both extensions come from migration `0.4`.
- Foreign keys always declared. `ON DELETE RESTRICT` (the default) everywhere: we disable people and close cases, we never delete them.
- Status values and ratings are enforced with `CHECK` constraints.
- Migration file name: `<UTC timestamp, 14 digits>_<task id>_<name>.sql`, for example `20261203090000_1.1_identity.sql`. Never edit a migration that is merged; add a new one. Run `npm run migrate`.
- A migration may only reference tables created by migrations already merged to `main`. That sets the order below.

## Migration order and owners
| Task | Owner | Creates | Needs merged first |
|---|---|---|---|
| 1.1 | A | principals, users, roles, principal_roles, sessions | 0.4 (done) |
| 2.1 | B | cases, attachments, screening_results | 1.1 (they reference principals) |
| 4.2 | B | documents, suggestions | 2.1 |
| 5.1 | A | feedback | 4.2 |
| 8.1 | B | self_help_attempts (**needs Person A's approval**) | 2.1 |

## 1.1 identity (A)
A user is a *principal*. `type` is `user` now and `service` later (a reporting dashboard account), so keep that structure.
```sql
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
```

## 2.1 cases (B)
`resolution` is the "what fixed it" note. It is required when a case is resolved, because the search for similar cases depends on it.
```sql
CREATE TABLE cases (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_by     uuid NOT NULL REFERENCES principals (id),
  assigned_to    uuid REFERENCES principals (id),
  problem        text NOT NULL,
  recent_events  text NOT NULL,
  what_was_tried text NOT NULL,
  status         text NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'in_progress', 'resolved')),
  resolution     text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  resolved_at    timestamptz,
  CONSTRAINT resolved_needs_resolution CHECK (status <> 'resolved' OR resolution IS NOT NULL)
);
CREATE INDEX cases_created_by_idx ON cases (created_by);
CREATE INDEX cases_status_idx ON cases (status);

-- The screenshot is optional ("recommended" in the form; decided by A, 2026-12-03): the app
-- accepts a case without one and only rejects a bad file (wrong type or too large). It is never
-- enforced by the database, because the file is stored after the case row exists.
-- (The merged 2.1 migration still carries the older wording; comments only, no schema change.)
CREATE TABLE attachments (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  case_id       uuid NOT NULL REFERENCES cases (id),
  stored_name   text NOT NULL UNIQUE,           -- random name on disk, outside the web root
  original_name text NOT NULL,
  content_type  text NOT NULL CHECK (content_type IN ('image/png', 'image/jpeg', 'image/webp')),
  size_bytes    integer NOT NULL CHECK (size_bytes > 0 AND size_bytes <= 5242880),
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX attachments_case_id_idx ON attachments (case_id);

-- One row per screening attempt. case_id is empty when the case was blocked and not saved.
CREATE TABLE screening_results (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  case_id             uuid REFERENCES cases (id),
  created_by          uuid NOT NULL REFERENCES principals (id),
  complete            boolean NOT NULL,
  missing             jsonb NOT NULL DEFAULT '[]',
  follow_up_questions jsonb NOT NULL DEFAULT '[]',
  method              text NOT NULL CHECK (method IN ('rules', 'llm')),
  model               text,
  created_at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX screening_results_case_id_idx ON screening_results (case_id);
```

## 4.2 retrieval and suggestions (B)
`documents` holds the text we search: the seed cases and, later, every resolved case (a copy taken when it is resolved). Retrieval is Postgres full-text search, no embeddings.
```sql
CREATE TABLE documents (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source         text NOT NULL CHECK (source IN ('seed', 'case')),
  source_case_id uuid REFERENCES cases (id),
  synthetic      boolean NOT NULL DEFAULT false,  -- true for hand-written seed cases
  title          text NOT NULL,
  body           text NOT NULL,                   -- problem, recent events, what was tried
  resolution     text NOT NULL,                   -- what fixed it
  created_at     timestamptz NOT NULL DEFAULT now(),
  search         tsvector GENERATED ALWAYS AS (
                   to_tsvector('english', title || ' ' || body || ' ' || resolution)
                 ) STORED
);
CREATE INDEX documents_search_idx ON documents USING gin (search);

CREATE TABLE suggestions (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  case_id            uuid NOT NULL REFERENCES cases (id),
  body               text NOT NULL,
  cited_document_ids uuid[] NOT NULL DEFAULT '{}',
  no_good_match      boolean NOT NULL DEFAULT false,
  model              text,
  created_at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX suggestions_case_id_idx ON suggestions (case_id);
```

## 5.1 ratings (A)
```sql
CREATE TABLE feedback (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  suggestion_id uuid NOT NULL REFERENCES suggestions (id),
  principal_id  uuid NOT NULL REFERENCES principals (id),
  rating        smallint NOT NULL CHECK (rating IN (-1, 1)),   -- -1 thumbs down, 1 thumbs up
  reason        text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (suggestion_id, principal_id)                          -- one rating per person per suggestion
);
```

## 8.1 self-help (B): Added by 8.1: needs approval from Person A
**Not yet approved.** The status line at the top describes the original schema; this section and the `selfhelp:use` row below are new and must be approved by Person A before this pull request merges.

Level 1 can ask for suggested steps (from similar past cases) before submitting a case, then say whether they worked. One row per request. `problem`, `recent_events` and `what_was_tried` store **the user's own draft text** (it may contain personal data, so it is treated like case text and never shown to anyone else). `steps` is exactly what was shown. `cited_document_ids` is kept for analytics and is never sent to Level 1. `outcome` is `NULL` until the person answers; `answered_at` is set with it. `case_id` is set if they later submit a case.
```sql
CREATE TABLE self_help_attempts (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_by         uuid NOT NULL REFERENCES principals (id),
  problem            text NOT NULL,
  recent_events      text NOT NULL,
  what_was_tried     text NOT NULL,
  steps              text NOT NULL,                    -- the plain-text steps shown to the person
  cited_document_ids uuid[] NOT NULL DEFAULT '{}',     -- analytics only, never shown to Level 1
  no_good_match      boolean NOT NULL DEFAULT false,
  model              text,
  outcome            text CHECK (outcome IN ('worked', 'did_not_work')),  -- NULL until answered
  case_id            uuid REFERENCES cases (id),       -- set if they later submit a case
  created_at         timestamptz NOT NULL DEFAULT now(),
  answered_at        timestamptz,
  CONSTRAINT outcome_pairs_answered_at CHECK ((outcome IS NULL) = (answered_at IS NULL))
);
CREATE INDEX self_help_attempts_created_by_idx ON self_help_attempts (created_by, created_at);
CREATE INDEX self_help_attempts_outcome_idx ON self_help_attempts (outcome);
```

## Roles and permissions
Code checks **permissions**, never role names: `can(principal, "case:read:all")`. Deny by default; every route names the permission it needs. Permissions are defined in code, one file per module (`src/modules/<module>/permissions.ts`), and the role-to-permission map is built from them. They are not database tables.

`own` means rows the person created (`cases.created_by = principal id`). `all` means every row.

| Permission | Meaning | level1 | level2 | admin |
|---|---|---|---|---|
| `case:create` | Submit a new case | yes | | |
| `case:read:own` | See cases you created, with their screenshots | yes | | |
| `case:read:all` | See every case and screenshot | | yes | yes |
| `case:update:status` | Change status, add the resolution | | yes | |
| `suggestion:read` | See suggested next steps and similar cases | | yes | yes |
| `suggestion:rate` | Rate a suggestion (thumbs up or down) | | yes | |
| `user:manage` | Reserved for later (no admin pages in this build) | | | yes |
| `report:read` | Read aggregate reports (counts only, never case text) | | | yes |
| `selfhelp:use` | Ask for self-help steps and say whether they worked (steps only, never other people's case data). Added by 8.1: needs approval from Person A | yes | | |

Rules that follow from this:
- **level1 never sees other people's cases**, screenshots, search results or suggestions. A screenshot is readable only if its parent case is.
- Attachments have no permissions of their own; they follow the parent case.
- Seed users (task 1.2): one each of level1, level2 and admin, with passwords from `.env`, never committed.
- `report:read` is declared now (admin dashboard, `src/modules/reports/`). Later (not in this build): `audit:read`, `corpus:manage`, and a `service` principal for a reporting dashboard.
