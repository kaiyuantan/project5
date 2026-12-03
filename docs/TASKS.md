# Triago: task list

> Running tasks in parallel with subagents? Read `docs/WORKFLOW.md`, and take each task's file list and "After" dependencies from `docs/OWNERSHIP.md`. Claim files before editing.

Owners: **A** = accounts, permissions, security, audit, admin. **B** = cases, screening, Level 2 UI, RAG, reports. **Both** = do together. Mark `[x]` when done. Do tasks in order within a phase; a phase needs the one before it.

## Phase 0: Decide and set up (Both)
- [ ] 0.1 Confirm the open decisions in `docs/PLAN.md` (language, database, embeddings, LLM privacy, hosting, deadline)
- [ ] 0.2 Agree the schema and the permission list, then freeze them. Changes after this need both people
- [x] 0.3 Project skeleton: `package.json`, TypeScript, lint, formatter, test runner, `npm start`, `docker-compose.yml` for Postgres
- [ ] 0.4 Migrations tool and a first migration; separate database users for the app and for migrations (migration runner and first migration done; separate database users still to do)
- [ ] 0.5 Write the golden set and the seed corpus (start now; slow and needed later). Target 30 resolved cases and 30 test cases

## Phase 1: Accounts and permissions (A)
- [ ] 1.1 Tables: principals, users, roles, permissions, role_permissions, principal_roles, sessions, audit_log
- [ ] 1.2 Seed the three roles, the permissions, and a first admin from `.env`
- [ ] 1.3 Login and logout: argon2id, server-side sessions, secure cookies, lockout after failures
- [ ] 1.4 `can()` check and an authorisation middleware; every route names its permission; deny by default
- [ ] 1.5 CSRF protection, helmet and CSP, rate limit on login, central error handler
- [ ] 1.6 Audit log writes for logins, denials, role changes (append-only)
- [ ] 1.7 Admin page: create and disable users, assign roles; cannot remove the last admin
- [ ] 1.8 Tests: each role against each route; login brute force; CSRF

## Phase 2: Cases and screening (B)
- [ ] 2.1 Tables: cases, attachments, screening_results
- [ ] 2.2 Case form (problem, recent events, what was tried, screenshot) with live four-item checklist
- [ ] 2.3 Upload handling: allowed types only, real type check, size cap, random names, stored outside web root, served only through an authorised route
- [ ] 2.4 Server-side validation and the rule-based screening check ("Please provide more information")
- [ ] 2.5 Level 1: list and view own cases. Level 2: list all cases, detail page, status change, case count
- [ ] 2.6 Tests: Level 1 cannot open another person's case or its screenshot; script in case text is escaped
- [ ] 2.7 Responsive layout checked at phone and desktop widths

## Phase 3: AI screening (B)
- [ ] 3.1 One LLM interface with a rule-based fallback; key only on the server
- [ ] 3.2 Structured-output screening: complete, missing, follow-up questions
- [ ] 3.3 Rate limit and spending cap on AI routes; prompt-injection handling (case text is data)
- [ ] 3.4 Tests: good cases, thin cases, injection attempts

## Phase 4: RAG (B, with A on permissions)
- [ ] 4.1 Decide the embedding provider (privacy check first)
- [ ] 4.2 Tables: documents, suggestions; load the seed corpus; require "what fixed it" when a case is closed
- [ ] 4.3 Embed and store; retrieve top 5 above a similarity cutoff; check retrieval against the golden set before adding generation
- [ ] 4.4 Generate next steps with citations or "no good match"
- [ ] 4.5 Suggestion panel on the Level 2 case page; Level 1 never sees it
- [ ] 4.6 (A) Permission tests: suggestions and search never leak other people's cases; redact personal data before embedding
- [ ] 4.7 (A) Corpus management page with audit entries

## Phase 5: Feedback and evaluation (B)
- [ ] 5.1 Thumbs up/down with an optional reason; one rating per person per suggestion
- [ ] 5.2 Helpfulness percentage on the admin page
- [ ] 5.3 Judge rubric; check it against human scores on 10 cases
- [ ] 5.4 `npm run eval`: scores the golden set, writes a report, compares with the previous run
- [ ] 5.5 Record model and prompt version on every AI row

## Phase 6: Reporting layer (B, A reviews)
- [ ] 6.1 Database views with aggregates only (per day, category, status; time to triage; helpfulness)
- [ ] 6.2 Small-number masking; one definition of "time saved" and "back and forth"
- [ ] 6.3 Reporting database user that can read only the views
- [ ] 6.4 Admin report page. Do not build the service account yet

## Phase 7: Security and release (A, with Both for the test)
- [ ] 7.1 Security pass: headers, rate limits, upload checks, permission tests all passing; `npm audit` clean or explained
- [ ] 7.2 Verify the current OWASP guidance for CSRF and argon2 settings
- [ ] 7.3 Dockerfile, HTTPS and `trust proxy` set correctly, secrets in the host's settings, backups with a tested restore
- [ ] 7.4 Run the brief's test: 3 people, same case; pass if average back and forth is under 3 emails
- [ ] 7.5 Demo script and README run instructions

## Later (design is ready, do not build now)
- [ ] L.1 Service account: `service_credentials` table, hashed keys, rotate and revoke, `/api/reports/*` endpoints, dashboard page
- [ ] L.2 Hybrid keyword and vector search
- [ ] L.3 Trend detection over time
- [ ] L.4 Postgres row-level security as a second layer
- [ ] L.5 Single sign-on or multi-factor

## Focus order if time is short
Phases 0 to 2 first (a working, secure, role-based app). Then 3 and 4 (the AI). Then 5. Reporting and the service account are the first to cut.
