-- Task 4.2 retrieval and suggestions: documents, suggestions.
-- Copied exactly from docs/SCHEMA.md ("4.2 retrieval and suggestions"). Needs the 2.1 cases table.
-- `documents` holds the text we search: the seed cases and, later, every resolved case
-- (a copy taken when it is resolved). Retrieval is Postgres full-text search, no embeddings.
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
