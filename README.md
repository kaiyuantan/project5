# Triago

_Log it once. Triage it fast._

![Triago landing page](docs/images/landing-page.png)

**Team:** Level 2 Technical Team  
**Category:** Work

When a case reaches the Level 2 technical team by phone, email or face to face, it often arrives with no context and no record of what has been tried. The team then goes back and forth with the affected user before work can start, and some cases take up to a week to get the full details. None of it is logged, so there is nothing to count when the team needs to show management the manpower these cases need.

Triago is a small web app that fixes the start of the case. Level 1 logs a case with the problem, what happened recently and what was tried (a screenshot is optional), and is stopped with specific follow-up questions if the detail is too thin. Level 2 opens the case with the detail already in hand and can triage it without going back to the user. Every case is logged, so an admin can see counts. The full problem statement is in [`product_brief.md`](product_brief.md).

## What works today

This list is checked against the code on `main`. Anything not merged is marked **in progress**.

- **Sign in and out** with argon2id password hashing and server-side sessions.
- **Three roles** (Level 1, Level 2, admin), enforced by permission checks, never by role names.
- **Case intake** for Level 1: a form with a live checklist, responsive on phone and desktop, with screenshot upload (PNG, JPEG or WebP, 5 MB at most).
- **Screening:** a case with thin detail is blocked with "Please provide more information" and a follow-up question per missing item. Rule-based by default; an LLM screen is used when a key is set, with the rules as the fallback.
- **Case lists:** Level 1 sees only their own cases. Level 2 and admin see all cases, filtered by status (New, In progress, Resolved).
- **Case detail and triage** for Level 2: change the status, assign the case to yourself, and record "What fixed it" (required to resolve a case).
- **Admin dashboard** at `/admin/dashboard`: counts only, never case text.
- **Suggested next steps** (retrieval over resolved past cases, with citations): the backend and the panel exist at `/suggestions/<case id>`, for Level 2 and admin only. **In progress:** the panel is not yet embedded in the case page, so today it is reached by its own URL.
- **Ratings** (thumbs up or down on a suggestion) and the **helpfulness percentage**: **in progress**.
- **Landing page and promo video** in [`site/`](site/).

Not built yet: the audit log, user management pages, rate limits and a spending cap on AI routes, the reporting service account, and embedding-based search. The list is in [`docs/TASKS.md`](docs/TASKS.md).

## Quick start

Needs Node 22 and PostgreSQL 16. Pick the Windows route or the Docker route for the database; the steps after that are the same. The first-time team setup is in [`docs/WORKFLOW.md`](docs/WORKFLOW.md).

### 1. Get the code and your `.env`

```bash
git clone https://github.com/kaiyuantan/project5
cd project5
cp .env.example .env     # then edit it, see "Your .env" below
npm install
```

### 2a. Database on Windows (no Docker)

Use a native Postgres 16. Run these in an admin PowerShell. The password `postgres` matches the default `DATABASE_URL` in `.env.example`.

```powershell
winget install PostgreSQL.PostgreSQL.16 --silent --override "--mode unattended --superpassword postgres --serverport 5432"
```

```powershell
$env:PGPASSWORD = "postgres"; & "C:\Program Files\PostgreSQL\16\bin\createdb.exe" -U postgres triago
```

Check it works (should print `1`):

```powershell
$env:PGPASSWORD = "postgres"; & "C:\Program Files\PostgreSQL\16\bin\psql.exe" -U postgres -d triago -tAc "select 1"
```

If `winget` is missing, install PostgreSQL 16 from postgresql.org with password `postgres` and port `5432`.

The migrations need the `pgcrypto` and `citext` extensions. A normal install ships them. If the migrate step complains, run this once:

```powershell
$env:PGPASSWORD = "postgres"; & "C:\Program Files\PostgreSQL\16\bin\psql.exe" -U postgres -d triago -c "create extension if not exists pgcrypto; create extension if not exists citext;"
```

### 2b. Database with Docker

```bash
npm run db:up            # starts Postgres 16 in Docker (docker-compose.yml)
```

`npm run db:down` stops it.

### 3. Create the tables, the users and the sample cases

```bash
npm run migrate          # creates the database tables
npm run seed             # creates the three demo users from your .env (safe to repeat)
npx tsx src/db/seeds/rag.ts   # loads the 10 sample resolved cases the suggestions search (safe to repeat)
npm run dev              # http://localhost:3000, check http://localhost:3000/health
```

`npm run seed` creates users only. The sample resolved cases are a separate command because they are the corpus for suggestions; without them suggestions say "no good match".

Open <http://localhost:3000> and sign in with one of the demo accounts. For a production-style run use `npm run build` then `npm start`.

### Your `.env`

`.env` is gitignored, so every person makes their own. Start from `.env.example` and set at least:

- `SESSION_SECRET`: 32 or more random characters. Generate one with `node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"`.
- `DATABASE_URL`: the default works if you used the steps above.
- `PORT`: 3000 by default. Change it if something else holds that port.
- `LOG_LEVEL`: lowercase only (`debug`, `info`, `warn` or `error`). `INFO` stops the app at startup.
- `TRUST_PROXY`: `0` locally. Behind a load balancer set `1`, or every user shares one login rate limit.
- `LLM_API_KEY`: optional. Leave it blank and the app uses its rule-based fallback for screening and suggestions. The key stays on the server and is never sent to the browser. Ask your teammate for it; never commit it.
- The seed users, by variable name: `SEED_LEVEL1_EMAIL` / `SEED_LEVEL1_PASSWORD`, `SEED_LEVEL2_EMAIL` / `SEED_LEVEL2_PASSWORD`, `SEED_ADMIN_EMAIL` / `SEED_ADMIN_PASSWORD`. Choose your own values, 12 or more characters. Never commit real passwords. `npm run seed` never changes an existing user, so to change a password, delete the user's rows first or use a fresh database.

### Demo accounts

| Account | Email variable | Password variable | What it can do |
|---|---|---|---|
| Level 1 | `SEED_LEVEL1_EMAIL` | `SEED_LEVEL1_PASSWORD` | Log cases; see only their own cases |
| Level 2 | `SEED_LEVEL2_EMAIL` | `SEED_LEVEL2_PASSWORD` | See all cases, triage, see suggestions |
| Admin | `SEED_ADMIN_EMAIL` | `SEED_ADMIN_PASSWORD` | See all cases (read only) and the dashboard |

The values live only in your own `.env`. This README never lists them.

## Pages

| URL | Who | What |
|---|---|---|
| `/login` | Anyone | Sign in. `/` sends you here or on to your case page |
| `/cases/new` | Level 1 | Log a case |
| `/cases` | Level 1: own cases. Level 2 and admin: all cases | Case list; add `?status=new`, `in_progress` or `resolved` to filter |
| `/cases/<id>` | The owner, Level 2, admin | Case detail. Level 2 also gets the status form. Anyone else gets a 404 |
| `/suggestions/<id>` | Level 2, admin | Suggested next steps with citations (a panel fragment today; see "What works today") |
| `/admin/dashboard` | Admin | Counts only. There is no link to it yet: type the URL |
| `/health` | Anyone | `{"status":"ok"}` |

Level 1 asking for `/suggestions/<id>` or `/admin/dashboard` gets a 403.

## Run the tests

```bash
npm test                 # unit and permission tests
npm run check            # typecheck, lint, format check and tests: run before every pull request
```

The database tests only run when `TEST_DATABASE_URL` is set in your shell (the test runner does not read `.env`); without it, 10 test files are skipped. Create a throwaway database (for example `triago_test`, with `pgcrypto` and `citext` enabled), then:

```powershell
$env:TEST_DATABASE_URL = "postgres://postgres:postgres@localhost:5432/triago_test"; npm test
```

```bash
TEST_DATABASE_URL=postgres://postgres:postgres@localhost:5432/triago_test npm test
```

Caveat: the test database is shared by every test run that points at it. Two people (or two worktrees) running the suite against the same database at the same time can fail each other's tests. Give each person and each worktree their own test database, and never point `TEST_DATABASE_URL` at the database you demo from.

## Demo video

A 2:06 walkthrough with voice-over of the workflow from the Level 1 and the Level 2 point of view: [`docs/media/triago-demo.mp4`](docs/media/triago-demo.mp4) (open the file, or download it, to play).

[![Watch the Triago demo video](site/media/poster.png)](docs/media/triago-demo.mp4)

## Landing page and promo video

The [`site/`](site/) folder holds a standalone landing page for the presentation and the promo video. Serve it on port 4177 (`cd site && python -m http.server 4177`, then open http://localhost:4177/), open `site/index.html` from disk, or see [`site/README.md`](site/README.md) for how to serve and present it. The video source and its voice-over script are in `site/video/` (see `site/video/SCRIPT.md`), and the rendered video is `site/media/triago-demo.webm`.

## Security notes

- **Permissions, not roles.** Every route names the permission it needs, code asks `can(principal, "case:read:all")`, and anything unnamed is denied.
- **Level 1 never sees other people's cases**: not in lists, by URL (404), through the screenshot route or in suggestions. Tests cover this.
- **Sessions and passwords:** argon2id hashes, server-side sessions in httpOnly, SameSite cookies, CSRF tokens on every state change, and a login rate limit (10 attempts per 15 minutes, per client and per account).
- **Browser hardening:** a strict Content Security Policy and other security headers, escaped output, server-side validation, restricted upload types and sizes, and screenshots stored outside the web root and served only through an authorised route.
- **AI safety:** case text and retrieved text are treated as untrusted data, personal data and secrets are redacted before case text goes to the suggestion model (the screening model does not redact yet), the model returns a fixed schema and has no tools, and citations the model invents are dropped. Database access uses parameterised queries only.

## Repo layout

```text
src/
  server.ts, app.ts       start-up and the Express app
  auth/, permissions/     sessions, passwords, can() and the permission catalogue
  middleware/             authorisation, CSRF, headers, rate limits, errors
  modules/<feature>/      users, cases, screening, rag, reports, feedback (in progress)
  db/                     client, migrations/ and seeds/
  public/, views/         shared CSS, brand files and page chrome
tests/                    unit, permission, security and database tests
docs/                     PLAN, SCHEMA, TASKS, WORKFLOW, OWNERSHIP, BRAND, DEMO
site/                     landing page and promo video
evals/                    golden set and reports (empty so far)
```

More: [`docs/PLAN.md`](docs/PLAN.md) (design), [`docs/SCHEMA.md`](docs/SCHEMA.md) (tables and permissions), [`docs/TASKS.md`](docs/TASKS.md) (task list), [`docs/BRAND.md`](docs/BRAND.md) (look and feel).

## Demo script

How to present Triago live in 5 to 7 minutes, with the setup checklist, exact clicks, the Q&A and a plan if something breaks: [`docs/DEMO.md`](docs/DEMO.md).

## For contributors

Two people work on this repo, each with their own Claude. Read [`CLAUDE.md`](CLAUDE.md), [`docs/WORKFLOW.md`](docs/WORKFLOW.md) and [`docs/OWNERSHIP.md`](docs/OWNERSHIP.md) before starting, and claim files before editing them.

| Command | What it does |
|---|---|
| `npm run dev` | Run the app and restart on changes |
| `npm run check` | Typecheck, lint, format check and tests |
| `npm test` | Tests only |
| `npm run migrate` | Apply new database migrations |
| `npm run build` / `npm start` | Compile (and copy static assets into `dist/`) and run the production build |
| `npm run format` | Auto-format the code |
| `npm run plan-wave -- --person <A\|B>` | Pick tasks that cannot clash on files |

### Reviewer agents

Six Claude Code subagents live in `.claude/agents/`. Each one reviews a single
area, files deduplicated GitHub issues, and fixes at most one issue per run in its
own git worktree with a pull request.

| Agent | Area |
|---|---|
| `security-reviewer` | Vulnerabilities, auth, secrets, crypto, dependency CVEs |
| `backend-reviewer` | Server-side functional bugs, API contracts, data access, concurrency |
| `frontend-reviewer` | UI logic, state, accessibility, browser compatibility |
| `devops-reviewer` | CI/CD, containers, IaC, dependency and build hygiene |
| `refactor-reviewer` | Duplication, dead code, complexity, structure |
| `quality-reviewer` | Lint, types, tests, docs |

All of them follow the shared rules in [`.claude/bot-policy.md`](.claude/bot-policy.md)
and check [`scripts/bot-quota.sh`](scripts/bot-quota.sh) before filing.

#### Anti-spam limits

- At most **3** new issues per agent per run, and **10** bot issues across all
  agents in any rolling 24 hours.
- At most **1** open PR per agent, and **6** open bot PRs in total.
- Existing open and recently closed issues and PRs are searched first; duplicates
  are never filed. One issue per root cause, related findings batched.
- Low-confidence findings and style nits go into one standing summary issue per
  agent (label `bot-summary`), updated by comment.
- Everything the agents open is labeled `bot-filed` and `agent:<name>`.
- When a limit is hit the agent stops and lists the rest in its report.

#### How to run them

- Run **one agent at a time**, or stagger them (one or two a day). Don't start all
  six at once on the same area: they would race on the duplicate check and the
  shared daily cap.
- Example: `Use the security-reviewer agent to review src/api/`.
- Suggested order: security, backend, frontend, devops, quality, then refactor last.
- **Pause switch:** open any issue with the label `bot-pause`; every agent stops
  filing and opening PRs until it is closed.
- Bot PRs are never merged by the agents. Review and merge them yourself.
- `scripts/bot-quota.sh <agent-name>` needs an authenticated `gh` CLI.


## License

[MIT](LICENSE). The seed cases and all names, numbers and cases in the demo material are invented.
