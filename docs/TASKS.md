# Triago: task list (3-hour build)

> Running tasks in parallel with subagents? Use the `assign-wave` skill (or read `docs/WORKFLOW.md`). File lists and "After" dependencies for each task are in `docs/OWNERSHIP.md`. Claim files before editing.

**Person A** = accounts, security, permission tests, ratings. **Person B** = cases, screening, AI, Level 2 screens. **Both** = a decision or a joint step. Mark `[x]` when merged (the merger ticks it in a docs-only commit after merging, not in a feature PR). The tasks in the sections below "In scope" are **not** in the 3-hour build.

## The demo we are building
1. Level 1 logs in and submits a thin case. It is blocked and shown specific follow-up questions.
2. They add the missing detail and submit.
3. Level 2 logs in, opens the case, and sees similar past cases with suggested next steps.
4. Level 2 rates a suggestion.
5. Level 1 tries to open someone else's case and is refused.

## Timeline (3 hours)

| Time | Person A | Person B |
|---|---|---|
| 0:00 to 0:10 | **Both:** 0.1 decisions, 0.2 freeze the tables and permissions | |
| 0:10 to 0:40 | 1.1 tables first (B's 2.1 waits for it), then 1.4 `can()` (B is waiting on this one) | 0.5 seed cases, then 2.1 tables as soon as A's 1.1 has merged |
| 0:40 to 1:10 | 1.3 login, 1.5 CSRF/helmet/rate limit (second agent), 1.2 seed users | 2.2 case form, 2.4 validation and screening |
| 1:10 to 2:00 | 2.6 + 1.8 permission and security tests, upload review | 2.3 uploads, 2.5 case lists, 3.1 and 3.2 LLM screening, 4.2 and 4.3 retrieval |
| 2:00 to 2:30 | 4.6 leak checks, 5.1 and 5.2 ratings | 4.4 suggestions, 4.5 suggestion panel |
| 2:30 to 2:50 | **Both:** 7.6 run the full demo together, fix what breaks | |
| 2:50 to 3:00 | 7.1 quick security pass | 7.5 README and demo script (**no new features**) |

## Handoffs
- **About 0:40, A to B:** `can()` and the login session, so B can protect case routes.
- **About 1:10, B to A:** case lists and the file route, so A can write the permission tests.
- **About 2:00, B to A:** the suggestion panel, so A can add the rating buttons.

## If someone falls behind
- A late: B uses a temporary stub for `can()` and swaps it when A's merges.
- B late: rule-based screening only, and 3 seed cases instead of 10.
- Anything 20 minutes over its slot: cut it and move on. Cut in this order: seed cases beyond 6, the helpfulness number, LLM screening (the rule-based check is enough).

## In scope

## Phase 0: Decide and set up (Both)
- [x] 0.1 Decide: retrieval uses Postgres full-text search (no embeddings), run locally only, who holds the LLM key, and whether case text may go to an external LLM
- [x] 0.2 Both read `docs/SCHEMA.md` (draft), fix anything wrong, then change its status to APPROVED: the tables, and the roles and permissions (level1, level2, admin; permissions defined in code)
- [x] 0.3 Project skeleton: `package.json`, TypeScript, lint, formatter, test runner, `npm start`, `docker-compose.yml` for Postgres
- [x] 0.4 Migrations tool and a first migration (done; separate database users for the app and for migrations are moved to the later list)
- [x] 0.5 (B) Write about 10 seed cases: realistic resolved cases with a "what fixed it" note (an agent drafts, a person corrects)

## Phase 1: Accounts and permissions (A)
- [x] 1.1 Tables: principals, users, roles, principal_roles, sessions (copy the SQL from `docs/SCHEMA.md`)
- [x] 1.2 Seed three users (Level 1, Level 2, admin) from `.env`
- [x] 1.3 Login and logout: argon2id, server-side sessions, secure cookies
- [x] 1.4 `can()` check and an authorisation middleware; every route names its permission; deny by default
- [x] 1.5 CSRF protection, helmet and CSP, rate limit on login, central error handler
- [ ] 1.8 Tests: each role against each route; login brute force; CSRF

## Phase 2: Cases and screening (B)
- [x] 2.1 Tables: cases, attachments, screening_results (copy the SQL from `docs/SCHEMA.md`; needs 1.1 merged first)
- [x] 2.2 Case form (problem, recent events, what was tried, screenshot) with a live four-item checklist; responsive from the start (phone and desktop)
- [x] 2.3 Upload handling: allowed types only, real type check, size cap, random names, stored outside the web root, served only through an authorised route
- [x] 2.4 Server-side validation and the rule-based screening check ("Please provide more information")
- [x] 2.5 Level 1: list and view own cases. Level 2: list all cases, detail page, status change, case count
- [ ] 2.6 (A) Tests: Level 1 cannot open another person's case or its screenshot; script in case text is escaped

## Phase 3: AI screening (B)
- [ ] 3.1 One LLM interface with a rule-based fallback; key only on the server
- [ ] 3.2 Structured-output screening (complete, missing, follow-up questions); case text is treated as data, never instructions; basic tests for good, thin and injection cases

## Phase 4: RAG with full-text search (B, with A on permissions)
- [ ] 4.2 Tables: documents, suggestions (copy the SQL from `docs/SCHEMA.md`); load the seed cases; Postgres full-text index; require "what fixed it" when a case is closed
- [ ] 4.3 Retrieve the top 5 similar cases with full-text search above a relevance cutoff
- [ ] 4.4 Generate next steps with citations of the cases used, or "no good match"
- [ ] 4.5 Suggestion panel on the Level 2 case page; Level 1 never sees it
- [ ] 4.6 (A) Tests: suggestions and search never leak other people's cases to Level 1; redact personal data before sending text to the LLM

## Phase 5: Ratings (A)
- [ ] 5.1 Table: feedback (copy the SQL from `docs/SCHEMA.md`); thumbs up/down with an optional reason; one rating per person per suggestion
- [ ] 5.2 Helpfulness percentage shown on the Level 2 page

## Phase 7: Finish (A, then Both)
- [ ] 7.1 Quick security pass: headers, rate limits, upload checks, permission tests all passing; `npm audit` clean or explained
- [ ] 7.5 (Both) README run instructions and the demo script
- [ ] 7.6 (Both) Run the full demo flow together and fix what breaks

## Optional, only if time is left (start by hand, not through the planner)
- [ ] 5.3 Judge rubric on 10 golden cases; check it against human scores
- [ ] 5.4 `npm run eval`: scores the golden set and writes a report

## After the hackathon (not in the 3-hour build)
- [ ] 1.6 Audit log writes for logins, denials, role changes (append-only)
- [ ] 1.7 Admin page: create and disable users, assign roles; cannot remove the last admin
- [ ] 2.7 Responsive layout checked on more devices
- [ ] 3.3 Rate limit and spending cap on AI routes; stronger prompt-injection handling
- [ ] 3.4 More screening tests: good cases, thin cases, injection attempts
- [ ] 4.1 Embedding provider decision (privacy check first), then replace full-text search with embeddings
- [ ] 4.7 Corpus management page with audit entries
- [ ] 5.5 Record model and prompt version on every AI row
- [ ] 6.1 Database views with aggregates only (per day, category, status; time to triage; helpfulness)
- [ ] 6.2 Small-number masking; one definition of "time saved" and "back and forth"
- [ ] 6.3 Reporting database user that can read only the views
- [ ] 6.4 Admin report page
- [ ] 7.2 Verify the current OWASP guidance for CSRF and argon2 settings
- [ ] 7.3 Dockerfile, HTTPS and `trust proxy` set correctly, secrets in the host's settings, backups with a tested restore
- [ ] 7.4 Run the brief's test: 3 people, same case; pass if average back and forth is under 3 emails
- [ ] 0.4b Separate database users for the app and for migrations
- [ ] L.1 Service account: `service_credentials` table, hashed keys, rotate and revoke, `/api/reports/*` endpoints, dashboard page
- [ ] L.2 Hybrid keyword and vector search
- [ ] L.3 Trend detection over time
- [ ] L.4 Postgres row-level security as a second layer
- [ ] L.5 Single sign-on or multi-factor
