-- Task 5.1 ratings: feedback.
-- Copied exactly from docs/SCHEMA.md ("5.1 ratings"). Needs the 4.2 suggestions table.
-- Level 2 rates a suggestion thumbs up (1) or down (-1) with an optional reason.
-- Ratings are stored, never used to change prompts automatically.
CREATE TABLE feedback (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  suggestion_id uuid NOT NULL REFERENCES suggestions (id),
  principal_id  uuid NOT NULL REFERENCES principals (id),
  rating        smallint NOT NULL CHECK (rating IN (-1, 1)),   -- -1 thumbs down, 1 thumbs up
  reason        text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (suggestion_id, principal_id)                          -- one rating per person per suggestion
);
