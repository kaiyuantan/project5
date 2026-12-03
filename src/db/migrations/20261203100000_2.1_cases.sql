-- Task 2.1 cases: cases, attachments, screening_results.
-- Copied exactly from docs/SCHEMA.md ("2.1 cases"). Needs the 1.1 identity tables (principals).
-- `resolution` is the "what fixed it" note. It is required when a case is resolved,
-- because the search for similar cases depends on it.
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

-- The screenshot is required by the app (checked in validation), not by the database,
-- because the file is stored after the case row exists.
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
