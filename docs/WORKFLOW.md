# Working with subagents and worktrees

Two people, each with their own Claude, each running several subagents in parallel. Every subagent works in its **own git worktree** (its own branch, `.env`, port and database). The danger is two agents editing the same file, so tasks are assigned by the **files they change**, and files are **claimed** before anyone touches them.

## 1. First-time setup (each person, once)
1. Install Git, Node 22, Docker Desktop, and the GitHub CLI if you use it.
2. `git clone https://github.com/kaiyuantan/project5` and `cd project5`.
3. Copy `.env.example` to `.env` and fill it in. This file is private and gitignored.
4. Start Postgres once task 0.3 has added `docker-compose.yml`: `docker compose up -d db`. Until then, worktrees are created without a database and the script tells you.
5. Check the scripts work: `scripts/claim.sh list` should print "no active claims".
If any step fails, ask your Claude to read this file and help you through it.

## 2. The rules for every agent
1. **Before starting, claim your files:** `scripts/worktree.sh create <task-id> <short-name> <A|B> <paths...>`. It claims the paths first and stops with a list of who holds them if another task has them. Take the paths from your task's row in `docs/OWNERSHIP.md`.
2. **If it says CONFLICT, don't work around it.** Wait, ask the holder, or split your task (section 4).
3. **Edit only the files you claimed.** Need another file? Claim it first (`scripts/claim.sh claim ...`), or note it in your PR for the owner.
4. **Reading is free.** Claims are only for writing.
5. **One task per agent, one branch** `task/<task-id>-<name>`. Start from fresh `origin/main` and **rebase onto `main` before opening a PR**.
6. **Tests are part of done**, as written in the task. Run them in your worktree.
7. **Never** put secrets in git, edit an old migration, or tick `docs/TASKS.md` in a feature PR.
8. **Open a PR into `main`. Merge your own lane's PRs.** Don't push feature work straight to `main`.
9. **After merge:** `scripts/worktree.sh remove <task-id>` (deletes the worktree and its database, and releases the claim), then push a docs-only commit ticking the task in `docs/TASKS.md`.
Worktrees live in `.claude/worktrees/` (gitignored). Each gets its own port (3100 to 3899) and database `triago_<task-id>`.

## 3. How the orchestrating Claude assigns tasks (do this before spawning anything)
1. **List the candidate tasks** from `docs/TASKS.md` whose "After" tasks are merged.
2. **Look up each task's write set** in `docs/OWNERSHIP.md`.
3. **Run `scripts/claim.sh list`** to see what your partner's agents (and your own) already hold. Your partner's claims count exactly like yours.
4. **Build a wave:** pick tasks whose write sets don't overlap each other or any live claim. Leave out the rest for a later wave.
5. **Cap the wave at about 3 agents per person.**
6. **Spawn one agent per task**, using the hand-off format below. Each agent creates its worktree with its paths, which claims them.
7. **When a PR merges,** release, then start the next wave.
Order matters: schema, dependency and permission changes go first because everything else depends on them. Put those in an early wave on their own.

### Hand-off format for a subagent
```
Task <id>: <title>   Lane: <A|B>   You are person <A|B>'s agent.
Read: CLAUDE.md, docs/PLAN.md, docs/OWNERSHIP.md, docs/WORKFLOW.md.
Done when: <the task's done condition and its tests>.
Files you may write (claim them): <write set>
Create your worktree: scripts/worktree.sh create <id> <name> <A|B> <paths...>
Do not edit any other file. If you need one, stop and report it.
Finish by: rebase on main, run tests, open a PR into main titled "<id>: <title>".
```

## 4. When two tasks need the same file
Work through these in order:
1. **Merge them** into one task for one agent, if both are small.
2. **Order them.** The second waits until the first is merged, then starts from fresh `main`.
3. **Split the file** so each task has its own (the module layout exists for this).
4. **Shared files** (`package.json`, layout, `.env.example`): follow their rules in `docs/OWNERSHIP.md`. They're short, separate PRs merged first.
Never let two agents edit the same file and "sort it out at merge".

## 5. Why claims work across both of you
The claim table lives on the `claims` branch on GitHub. Taking a claim is a `git push`. If your partner's agent pushed one a moment earlier, git rejects yours, and the script re-reads the table, finds the overlap and stops. So there is no shared document to forget to update, and two people can't both win. Two paths overlap if they're equal or one is a folder that contains the other (so claiming `src/modules/cases/` also blocks `src/modules/cases/routes.ts`).

Commands:
```bash
scripts/claim.sh list
scripts/claim.sh claim <task-id> <A|B> <path>...
scripts/claim.sh release <task-id>
scripts/worktree.sh create <task-id> <short-name> <A|B> <path>...
scripts/worktree.sh remove <task-id>
```

## 6. If something goes wrong
- **A claim is stuck** (the agent died): the owner runs `scripts/claim.sh release <task-id>`. Claims have a timestamp, so stale ones are easy to spot in `list`.
- **Two PRs still conflict:** the second one rebases onto `main` and resolves the conflict. Then fix why it happened: an incomplete write set in `docs/OWNERSHIP.md` or a missed claim.
- **No Postgres:** the script says so and carries on. Start it with `docker compose up -d db` and create the database it printed.
