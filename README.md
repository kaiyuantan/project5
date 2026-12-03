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
