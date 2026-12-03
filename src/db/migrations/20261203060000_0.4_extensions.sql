-- Extensions used across the schema.
-- pgcrypto: gen_random_uuid() for ids. citext: case-insensitive email addresses.
-- (The vector extension is added later by task 4.2, when RAG needs it.)
CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS citext;
