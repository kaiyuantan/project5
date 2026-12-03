# Triago: plan

## Open decisions (defaults assumed until confirmed; update here when decided)
| # | Decision | Default assumed |
|---|---|---|
| 1 | Language | TypeScript |
| 2 | Database | PostgreSQL (Docker locally, managed when hosted) |
| 3 | Frontend | Server-rendered pages, no framework |
| 4 | LLM provider | **Decided (0.1):** OpenAI-compatible gateway at `https://opencode.ai/inference/go/openai/v1`, model `deepseek-v4.1-flash` (reasoning effort low for screening; `hy4-flash` is the cheaper fallback), behind one interface with a rule-based fallback. Both people hold the key. Avoid the free `-contributor` models: they train on your data |
| 5 | Embeddings | **Decided (0.1):** none in the 3-hour build; retrieval uses Postgres full-text search. Later: `text-embedding-3-small` or `qwen3-embedding-8b` are on the same gateway (task 4.1, after the hackathon) |
| 6 | Sending case text to an external LLM | **Decided (0.1):** allowed for the hackathon, using a model with no training on data and zero data retention |
| 7 | Seed corpus | Hand-written synthetic resolved cases, labelled as synthetic |
| 8 | Level 2 sees all cases or only assigned | All cases (add teams table if this changes) |
| 9 | Admins create custom roles | No, fixed roles at first |
| 10 | Sign-in | Email and password; admin creates accounts; no public signup |
| 11 | Hosting target and deadline | **Decided (0.1):** run locally only; 3-hour build |

## Roles and permissions
Roles grant permissions; code checks permissions. `own` = records the user created, `all` = every record.

| Permission | Level 1 | Level 2 | Admin |
|---|---|---|---|
| case:create | yes | | |
| case:read:own | yes | | |
| case:read:all | | yes | yes |
| case:update:status | | yes | |
| suggestion:read | | yes | yes |
| suggestion:rate | | yes | |
| corpus:manage | | yes | yes |
| user:manage | | | yes |
| report:read | | | yes |
| audit:read | | | yes |

## Data model
- principals (id, type user|service, display name, active, created, disabled)
- users (principal id, email, password hash, failed logins, locked until, last login)
- roles, permissions, role_permissions, principal_roles (granted by, when, expiry)
- sessions (principal id, expiry, ip, user agent)
- cases (id, created by, assigned to, problem, recent events, what was tried, status, resolution, timestamps)
- attachments (case id, stored name, original name, type, size)
- screening_results (case id, complete, missing, questions, model, prompt version)
- documents (source case|article, text, synthetic flag, embedding, embedding model)
- suggestions (case id, text, cited document ids, model, prompt version)
- feedback (suggestion id, principal id, rating, reason)
- eval_runs, eval_results (run id, prompt version, golden case id, scores, judge reason)
- audit_log (principal id, action, target, result, ip, time), append-only
Record model and prompt version on every AI row so runs can be compared.

## Service account add-on (design now, build later)
A principal of type `service` with a `reporting` role holding only `report:read`. Credentials are hashed API keys (shown once, rotatable, revocable) in a `service_credentials` table. It reads aggregate database views only (counts per day/category/status, time to triage, helpfulness rate), with small-number masking. Build `/api/reports/*` first, then a dashboard page on top. Now: use the principal table, check permissions, keep reporting in its own module.

## AI design
- **Screening:** LLM returns `{complete, missing[], follow_up_questions[]}` as structured output; rule-based fallback (all four fields, minimum lengths, screenshot present).
- **RAG:** chunk a resolved case into one document, embed, store; retrieve top 5 above a similarity cutoff; generate next steps that cite their source or say "no good match". Respect permissions and redact personal data before embedding.
- **Judge:** golden set of 30 to 50 team-written cases; rubric scores relevance, grounding, invention; check the judge against human scores on 10 cases; `npm run eval` compares with the last run.
- **Feedback:** thumbs up/down with an optional reason; helpfulness percentage; humans change prompts.

## Folder structure
```
project5/
  CLAUDE.md  README.md  product_brief.md  .env.example
  docs/        PLAN.md  TASKS.md
  src/
    config/        env loading and validation
    db/            migrations/  seeds/
    middleware/    authz, csrf, rate limit, errors, headers
    auth/          login, sessions, password hashing
    permissions/   permission list and can() check
    modules/
      cases/       routes, queries, validation, attachments
      screening/   LLM interface + rule-based fallback
      rag/         chunk, embed, retrieve, generate
      feedback/    ratings
      users/       admin user and role management
      reports/     aggregate views and endpoints
      audit/       append-only log
    views/         templates
    public/        css, js
  evals/         golden/  reports/  runner and judge
  tests/         permissions/  security/  screening/
  scripts/       seed, dev helpers
```

## Milestone order
1 Skeleton, database, login, roles. 2 Case form and rule-based screening. 3 Seed corpus and golden set (early; everything after depends on it). 4 Embeddings and retrieval, checked against the golden set. 5 Suggestions with citations. 6 Rating buttons and helpfulness figure. 7 Eval runner and judge. 8 Security pass, then demo. Cut order if short on time: hybrid search, then trend over time, then the judge. Keep the golden set and plain retrieval.

## Risks
Weak seed corpus makes RAG look bad. Embedding provider undecided. The judge can mislead (verify against human scores). Too little feedback data (say what is real in the demo).
