# project5

## Reviewer agents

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

### Anti-spam limits

- At most **3** new issues per agent per run, and **10** bot issues across all
  agents in any rolling 24 hours.
- At most **1** open PR per agent, and **6** open bot PRs in total.
- Existing open and recently closed issues and PRs are searched first; duplicates
  are never filed. One issue per root cause, related findings batched.
- Low-confidence findings and style nits go into one standing summary issue per
  agent (label `bot-summary`), updated by comment.
- Everything the agents open is labeled `bot-filed` and `agent:<name>`.
- When a limit is hit the agent stops and lists the rest in its report.

### How to run them

- Run **one agent at a time**, or stagger them (one or two a day). Don't start all
  six at once on the same area: they would race on the duplicate check and the
  shared daily cap.
- Example: `Use the security-reviewer agent to review src/api/`.
- Suggested order: security, backend, frontend, devops, quality, then refactor last.
- **Pause switch:** open any issue with the label `bot-pause`; every agent stops
  filing and opening PRs until it is closed.
- Bot PRs are never merged by the agents. Review and merge them yourself.
- `scripts/bot-quota.sh <agent-name>` needs an authenticated `gh` CLI.

## Triago

**Team:** Level 2 Technical Team  
**Category:** Work

Triago is a case intake tool that gets cases to the Level 2 technical team with the details already in hand. Level 1 logs the problem, a screenshot, what happened recently and what was tried, and is stopped if the detail is too thin. Level 2 can then triage the case without going back to the user. That cuts the back and forth, which can stretch to a week. It also logs cases for the first time, so the team can show management the manpower they need.

## Getting started

Needs Node 22 and Docker. The first-time team setup is in [`docs/WORKFLOW.md`](docs/WORKFLOW.md).

```bash
cp .env.example .env     # then set SESSION_SECRET (see the comment in the file)
npm install
npm run db:up            # starts Postgres in Docker
npm run migrate          # creates the database tables
npm run dev              # http://localhost:3000/health
```

### No Docker? Install Postgres directly (Windows)

Skip `npm run db:up` and use a native Postgres 16 instead. Run these in an admin PowerShell. The password `postgres` matches the default `DATABASE_URL` in `.env.example`.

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

If `winget` is missing, install PostgreSQL 16 from postgresql.org with password `postgres` and port `5432`. The database tests need a throwaway database: create a second one (`createdb ... triago_test`) and set `TEST_DATABASE_URL` to it.

### Your `.env`

`.env` is gitignored, so every person makes their own. Start from `.env.example` and set at least:

- `SESSION_SECRET`: 32 or more random characters. Generate one with `node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"`.
- `DATABASE_URL`: the default works if you used the steps above.
- The seed users: `SEED_LEVEL1_EMAIL` / `SEED_LEVEL1_PASSWORD`, `SEED_LEVEL2_EMAIL` / `SEED_LEVEL2_PASSWORD`, `SEED_ADMIN_EMAIL` / `SEED_ADMIN_PASSWORD`. Passwords need 12 or more characters. Never commit real passwords.

Then run `npm run migrate`, `npm run seed` (safe to repeat; it never changes an existing user) and `npm run dev`, and open <http://localhost:3000/health>.

| Command | What it does |
|---|---|
| `npm run dev` | Run the app and restart on changes |
| `npm run check` | Typecheck, lint, format check and tests (run before every pull request) |
| `npm test` | Tests only. Set `TEST_DATABASE_URL` to a throwaway database to include the migration tests |
| `npm run migrate` | Apply new database migrations |
| `npm run build` / `npm start` | Compile (and copy static assets into `dist/`) and run the production build. Behind a load balancer set `TRUST_PROXY=1`, or every user shares one login rate limit |
| `npm run format` | Auto-format the code |

The project plan is in [`docs/PLAN.md`](docs/PLAN.md) and the task list is in [`docs/TASKS.md`](docs/TASKS.md).
