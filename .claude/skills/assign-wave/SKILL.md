---
name: assign-wave
description: Pick the next safe batch of Triago tasks and hand them to subagents without file conflicts. Use when the user says "assign tasks", "start the next wave", "what can we work on next", "spawn agents for the tasks", or finishes a pull request and wants the next work.
---

# Assign a wave of tasks

Two people each run their own Claude and subagents on this repo. Two agents editing the same file is the main thing that goes wrong, so tasks are assigned by the **files they change**. A script does the checking; you do the judgment and the spawning.

## 1. Know who you are
Ask the user "Are you person A or B?" if it isn't obvious from the conversation. A takes accounts, security and audit. B takes cases, screening, AI and reports. Never assign the other person's lane.

## 2. Get current
```bash
git fetch origin main && git pull --rebase origin main
```
Merged work must be ticked in `docs/TASKS.md` for the next tasks to unlock. If a task is clearly merged but unticked, tell the user, and use `--assume-done <ids>` for this run. Don't tick it yourself in a feature branch.

## 3. Run the planner
```bash
npm run plan-wave -- --person <A|B> --max 3
```
It reads `docs/TASKS.md` (done, lane), `docs/OWNERSHIP.md` (write sets, dependencies) and the live claims from both people, then prints a wave of tasks with disjoint files, a hand-off block for each, and a list of tasks left out with the reason.
- `--max` is the number of agents at once. Keep it at 3 or fewer per person; more costs more in merges than it saves.
- If it says it can't read claims, fix that (`scripts/claim.sh list`). Don't pass `--no-claims` unless you are sure there are none.

## 4. Check the wave before spawning (your judgment)
The script trusts `docs/OWNERSHIP.md`. Check three things:
- **Does each write set match the task?** Read the task in `docs/TASKS.md`. If it obviously needs a file that isn't listed, don't spawn it. Tell the user and propose an edit to `docs/OWNERSHIP.md` as a pull request.
- **Shared files:** package.json, layout, `.env.example`, migrations and permissions have special rules in `docs/OWNERSHIP.md`. A dependency change is its own tiny PR, merged first, so put it in an early wave alone.
- **Schema first:** if a wave contains a table-creating migration and tasks that use that table, the script will already have ordered them. Don't override it.

## 5. Spawn one agent per task
Use the Agent tool, one agent per task in the wave, with the hand-off block from the planner as the prompt, unchanged. Each agent's first step is the `scripts/worktree.sh create ...` line in its block. That claims the files and makes an isolated worktree, and it refuses if someone holds the files.
- Start them in parallel, in a single message.
- If an agent reports CONFLICT, don't work around it: drop the task from this wave and tell the user who holds the files.

## 6. When pull requests merge
For each merged task: `scripts/worktree.sh remove <task-id>` (releases the claim), then ask the user to tick `docs/TASKS.md` in a docs-only commit, and run this skill again for the next wave.

## Never
- Never edit the same file as another agent. Never skip the claim step.
- Never assign the other person's lane or a task marked "Both" (those are decisions for the two humans).
- Never push feature work straight to `main`; each task is a branch and a pull request.
