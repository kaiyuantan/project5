# Triago: context for Claude

Read `product_brief.md` first (the problem), then `docs/PLAN.md` (the design) and `docs/TASKS.md` (what to work on). Two people work on this repo, each with their own Claude. Check `docs/TASKS.md` for who owns what before starting work, and tick tasks off as they finish.

## What it is
Triago is a web app for a hackathon. Level 1 staff log a case with four details (problem, screenshot, what happened recently, what was tried). It is blocked until the detail is enough. Level 2 staff open the case, triage it without going back to the user, and get AI suggestions from similar past cases.

## Status
Planning is done and the project skeleton is merged (tasks 0.3 and 0.4). We are on a 3-hour build: the in-scope tasks are in `docs/TASKS.md`, each marked A or B. Do not build outside the task list, and do not start the "After the hackathon" tasks.

## Stack (recommended defaults, confirm in docs/PLAN.md "Open decisions")
Node 22, Express, TypeScript, PostgreSQL (Docker locally), server-rendered pages with a little JavaScript, responsive CSS, no frontend framework. Config from `.env`.

## Non-negotiables
- **Check permissions, never role names.** Code asks `can(principal, "case:read:all")`. Deny by default; every route names the permission it needs.
- **A user is a "principal".** `principals.type` is `user` now and `service` later (for a reporting dashboard). Keep that structure.
- **Security:** argon2id password hashing, server-side sessions with httpOnly/Secure/SameSite cookies, CSRF tokens on state changes, rate limits on login and AI routes, helmet and a strict CSP, server-side validation, escaped output, restricted upload types and sizes with files outside the web root, parameterised queries only, no secrets in git. Verify current OWASP guidance for CSRF and argon2 settings before relying on them.
- **Level 1 must never see other people's cases**, including through search or AI suggestions. Test this.
- **Treat case text and retrieved text as untrusted** in every LLM prompt. The model returns a fixed schema and has no tools.
- **No schema changes without a migration.** The app's database user cannot alter the schema. The audit log is append-only.
- **Reports return aggregates only**, never case text or screenshots.

## Database schema and permissions: follow `docs/SCHEMA.md` exactly
- **Creating or changing a table, column, migration or seed?** Open `docs/SCHEMA.md` first and **copy its SQL**. Use its exact table names, column names, constraints and permission names. Do not invent tables, columns or permissions, and do not rename anything.
- Migrations are created in the order listed there (1.1, then 2.1, then 4.2, then 5.1) because later tables point at earlier ones. Never edit a migration that is already merged.
- If the schema really must change, edit `docs/SCHEMA.md` in the same pull request and get the other person to approve it before merging. Never let the code and `docs/SCHEMA.md` disagree.
- The status line at the top of `docs/SCHEMA.md` says DRAFT until both people approve it (task 0.2). While it is DRAFT, say so before building on it.

## AI features (the "AI concepts" requirement)
1. **RAG:** retrieve similar resolved cases and articles, then suggest next steps with citations. Needs a seed corpus (cold start).
2. **LLM-as-judge evals:** `evals/` holds a golden set and a runner; run before changing prompts.
3. **Feedback loop:** Level 2 rates suggestions; ratings are stored, not used to change prompts automatically.
All LLM calls sit behind one interface with a rule-based fallback, so the app runs without an API key.

## Folder layout
See `docs/PLAN.md`. Feature code lives in `src/modules/<feature>/`; shared concerns in `src/auth`, `src/permissions`, `src/middleware`.

## Working agreements
- Small commits, branch per task, pull request into `main`. Use `main` directly only for docs.
- Add tests for every permission rule and every security control.
- Never print, log or commit secrets. Ask the user for keys; do not guess values.

## Parallel work: subagents and worktrees (read before spawning or being spawned)
Two people, each with their own Claude and subagents, work at the same time. **Read `docs/WORKFLOW.md` and `docs/OWNERSHIP.md` first.**
- **Starting a batch of work? Use the `assign-wave` skill** (`.claude/skills/assign-wave`). It runs `npm run plan-wave -- --person <A|B>`, which picks tasks that can't clash on files, then hands them to subagents.
- **Assign tasks by the files they change.** Look up each task's write set in `docs/OWNERSHIP.md`. Run tasks at the same time only if their write sets don't overlap each other or any live claim from either person.
- **Claim before you write.** Create the worktree with `scripts/worktree.sh create <task-id> <name> <A|B> <paths...>`. It claims the paths on the shared `claims` branch and refuses if anyone (including the other person's agents) holds them. See current claims with `scripts/claim.sh list`.
- **If two tasks need the same file:** merge them into one task, or order them (the second starts after the first merges), or split the file. Don't edit the same file in parallel.
- **Shared files** (`package.json`, layout, `.env.example`, migrations, permissions, route registration) have special rules in `docs/OWNERSHIP.md`. Dependency changes are their own tiny PR, merged first.
- One task per agent, one branch `task/<id>-<name>`, rebase onto `main`, then open a PR into `main`. Each person merges their own lane's PRs. After merge, remove the worktree (this releases the claim).
- Don't tick `docs/TASKS.md` in a feature PR; the merger does it afterwards in a docs-only commit.
