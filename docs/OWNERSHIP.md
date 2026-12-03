# File ownership and task file lists

Used to decide which tasks can run at the same time. See `docs/WORKFLOW.md` for the rules.

## 1. Who owns which paths (default lane)
Working in your own lane needs no permission, but you still **claim** the files first (`scripts/claim.sh`). Touching the other lane's paths needs a claim and a message to the owner.

| Lane | Paths |
|---|---|
| **A** (accounts, security) | `src/auth/`, `src/permissions/`, `src/middleware/`, `src/config/`, `src/db/` (except seeds for B's modules), `src/modules/users/`, `src/modules/audit/`, `tests/permissions/`, `tests/security/`, `package.json`, `package-lock.json`, `Dockerfile`, `docker-compose.yml`, `src/app.ts`, `src/server.ts` |
| **B** (cases, AI, UI) | `src/modules/cases/`, `src/modules/screening/`, `src/modules/rag/`, `src/modules/feedback/`, `src/modules/reports/`, `src/views/`, `src/public/`, `evals/`, `tests/screening/` |
| **Humans only** | `CLAUDE.md`, `docs/PLAN.md`, `docs/WORKFLOW.md`, this file. Agents propose changes in their pull request description |
| **Needs both people** | `docs/SCHEMA.md` (tables and permission names): change it only in a pull request the other person has approved before merge |

## 2. Shared files and how each is made conflict-free
The best fix is to make a shared file unnecessary. Where that isn't possible, one rule applies.

| Shared thing | Rule | Why it can't collide |
|---|---|---|
| Route registration | `src/app.ts` auto-loads every `src/modules/*/index.ts` (each exports a `router`). Nobody edits `app.ts` to add a module | Each module is its own folder |
| Permission list | Each module declares its own in `src/modules/<x>/permissions.ts` (`key`, `description`, `grantedTo`). The seed script gathers them | No central list to edit |
| Database migrations | New file only: `src/db/migrations/<UTC timestamp>_<task-id>_<name>.sql`. **Never edit an existing migration** | Timestamps differ, and old files never change |
| Table ownership | The module that creates a table owns it. Another module may reference it by foreign key only after the owner's migration is merged | Gives a clear order (see "After" below) |
| Module templates and CSS | In the module's own folder: `src/modules/<x>/views/`, `src/public/css/<x>.css` | Per-module files |
| Layout and base CSS | `src/views/layout.*`, `src/public/css/base.css` are B's. Others ask B | Single writer |
| `package.json`, `package-lock.json` | **Dependency PR rule:** a dependency change is its own tiny pull request touching only those two files. Claim them, merge it first, then everyone rebases. Never bundle a dependency change into a feature PR | Short-lived, merged before others branch |
| `.env.example` | Append-only, one variable per line under a `# module` comment. `.gitattributes` sets `merge=union` so both sides are kept | Git merges both |
| `docs/TASKS.md` | Don't tick tasks in a feature PR. After merging, the merger pushes a docs-only commit that ticks it (`git pull --rebase` first) | Tiny, separate commits |
| Tests | One file per task: `tests/<area>/<task-id>-<name>.test.ts` | No shared test file |
| `src/db/seeds/` | One seed file per module: `src/db/seeds/<module>.ts` | Per-module files |

If a task seems to need a shared file not listed here, stop, claim it, and make the smallest possible separate PR.

## 3. Task file lists (write sets)
Before you start a task, claim exactly these paths (add more only if needed, and claim them too). **After** means the task must be merged first. Two tasks may run at the same time only if their write sets don't overlap, and neither is after the other.

### Phase 0 (one person, in order; no parallel work yet)
| Task | Lane | Writes | After |
|---|---|---|---|
| 0.3 skeleton | A | `package.json`, `package-lock.json`, `tsconfig.json`, lint and test config, `docker-compose.yml`, `src/app.ts`, `src/server.ts`, `src/config/` | none |
| 0.4 migrations tool | A | `src/db/` (tool and first migration) | 0.3 |
| 0.2 schema and permission list | Both | `docs/PLAN.md` (humans) | 0.1 |
| 0.5 golden set and seed corpus | B | `evals/golden/`, `src/db/seeds/rag.ts` | none (no code needed) |

### Phase 1 (A)
| Task | Writes | After |
|---|---|---|
| 1.1 tables | `src/db/migrations/*_1.1_*.sql` | 0.4 |
| 1.2 seed roles, admin | `src/db/seeds/auth.ts`, `.env.example` (append) | 1.1 |
| 1.3 login, sessions | `src/auth/`, `src/modules/users/index.ts`, `tests/security/1.3-*.test.ts` | 1.1 |
| 1.4 `can()` and authz middleware | `src/permissions/`, `src/middleware/authz.ts`, `tests/permissions/1.4-*.test.ts` | 1.1 |
| 1.5 CSRF, helmet, rate limit, errors | `src/middleware/csrf.ts`, `src/middleware/headers.ts`, `src/middleware/rate-limit.ts`, `src/middleware/errors.ts`, `tests/security/1.5-*.test.ts` | 0.3 |
| 1.6 audit log | `src/modules/audit/`, `src/db/migrations/*_1.6_*.sql` | 1.1 |
| 1.7 admin page | `src/modules/users/` | 1.3, 1.4 |
| 1.8 tests | `tests/permissions/`, `tests/security/` (new files only) | 1.3, 1.4, 1.5 |

### Phase 2 (B)
| Task | Writes | After |
|---|---|---|
| 2.1 tables | `src/db/migrations/*_2.1_*.sql` | 1.1 |
| 2.2 case form | `src/modules/cases/index.ts`, `src/modules/cases/routes.ts`, `src/modules/cases/views/case-form.*`, `src/modules/cases/permissions.ts`, `src/public/css/cases.css` | 2.1, 1.4 |
| 2.3 uploads | `src/modules/cases/attachments.ts`, `src/modules/cases/views/attachment-*`, `tests/security/2.3-*.test.ts` | 2.2 |
| 2.4 validation and rule screening | `src/modules/cases/validation.ts`, `src/modules/screening/rules.ts`, `src/modules/screening/index.ts` | 2.2 |
| 2.5 Level 1 and Level 2 lists | `src/modules/cases/views/case-list.*`, `src/modules/cases/views/case-detail.*`, `src/modules/cases/queries.ts` | 2.2 |
| 2.6 tests | `tests/permissions/2.6-*.test.ts` | 2.2, 2.5 |
| 2.7 responsive | `src/public/css/base.css`, `src/views/layout.*` | 2.5 |

### Phases 3 to 5 (B; A reviews 4.6 and 4.7)
| Task | Writes | After |
|---|---|---|
| 3.1 LLM interface | `src/modules/screening/llm.ts`, `.env.example` (append) | 2.4 |
| 3.2 structured screening | `src/modules/screening/llm-screen.ts` | 3.1 |
| 3.3 rate limit, injection handling | `src/modules/screening/guard.ts` | 3.1 |
| 3.4 tests | `tests/screening/3.4-*.test.ts` | 3.2, 3.3 |
| 4.2 tables, corpus load | `src/db/migrations/*_4.2_*.sql`, `src/db/seeds/rag.ts` | 2.1 |
| 4.3 embed and retrieve | `src/modules/rag/embed.ts`, `src/modules/rag/retrieve.ts` | 4.2 |
| 4.4 generate | `src/modules/rag/generate.ts` | 4.3, 3.1 |
| 4.5 suggestion panel | `src/modules/rag/index.ts`, `src/modules/rag/views/`, `src/modules/rag/permissions.ts` | 4.4 |
| 4.6 (A) permission tests, redaction | `src/modules/rag/redact.ts`, `tests/permissions/4.6-*.test.ts` | 4.3 |
| 4.7 (A) corpus page | `src/modules/rag/admin/` | 4.2, 1.6 |
| 5.1 ratings | `src/modules/feedback/`, `src/db/migrations/*_5.1_*.sql` | 4.5 |
| 5.2 helpfulness figure | `src/modules/reports/helpfulness.ts` | 5.1 |
| 5.3 judge | `evals/judge/` | 0.5 |
| 5.4 eval runner | `evals/run.ts`, `evals/reports/`, `package.json` scripts via the dependency PR rule | 5.3 |

### Phases 6 and 7
| Task | Lane | Writes | After |
|---|---|---|---|
| 6.1 to 6.4 reporting | B | `src/modules/reports/`, `src/db/migrations/*_6.*_*.sql` | 5.2 |
| 7.1 security pass | A | `tests/security/`, `src/middleware/` fixes | all |
| 7.3 deploy | A | `Dockerfile`, hosting config | all |

## 4. Same-file situations
If two tasks truly need the same file:
1. **Merge them into one task** with one agent, if they're small.
2. Otherwise **order them**: the second starts after the first is merged (the "After" column).
3. Otherwise **split the file** so each task has its own (for example `validation.ts` and `screening/rules.ts`).
4. Only as a last resort, share it under the shared-files rules above.
