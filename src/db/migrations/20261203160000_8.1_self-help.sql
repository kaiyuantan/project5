-- Task 8.1 self-help: Level 1 asks for suggested steps before submitting a case.
-- Copied exactly from docs/SCHEMA.md ("8.1 self-help"). Needs cases (2.1) and principals (1.1).
-- Stores the user's own draft text, the steps shown, and whether they said it worked.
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
