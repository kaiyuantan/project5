# Reviewer bot policy (shared by all six agents)

Every agent in `.claude/agents/` must read and follow this file before it files
an issue or opens a PR. Where an agent's own prompt and this file disagree, the
stricter rule wins.

## The six agents and what each one owns

Each finding has exactly one owner. If you find something outside your lane,
do not file it: mention it in your final report so the right agent can pick it up.

| Agent | Owns | Does NOT own |
|---|---|---|
| `security-reviewer` | Vulnerabilities, authn/authz, injection, secrets in code, crypto, unsafe deserialization, SSRF, dependency CVEs | Style, general bugs without security impact |
| `backend-reviewer` | Server-side functional bugs: logic errors, error handling, API contracts, data/DB access, concurrency, performance | Security vulns, UI, CI config |
| `frontend-reviewer` | Client-side bugs: UI logic, state, rendering, accessibility, browser compatibility, client performance | Server code, security vulns (XSS goes to security) |
| `devops-reviewer` | CI/CD workflows, Dockerfiles, IaC, build scripts, dependency/version hygiene, release config, environment config | Application logic, secret leaks in app code (security) |
| `refactor-reviewer` | Code cleanliness: duplication, dead code, overly complex functions, poor module boundaries, naming, structural refactors | Behaviour changes, lint-rule violations, tests |
| `quality-reviewer` | Linting and formatting, type errors, missing/flaky/broken tests, test coverage gaps, docs and README accuracy | Refactors, functional bugs (it may add a failing test for one, but files the bug under the owner's label) |

## Hard limits (anti-spam)

These are ceilings, not targets. Filing zero issues is a fine outcome.

| Limit | Value |
|---|---|
| New issues per agent per run | **3** max |
| New bot issues across all six agents, rolling 24 h | **10** max |
| Open PRs per agent at once | **1** max |
| Open bot PRs across all agents at once | **6** max |
| Low-confidence / style-nit findings | one standing summary issue per agent, updated by comment, never new issues |

Check the current counts with `scripts/bot-quota.sh <agent-name>` **before**
filing each issue and before opening a PR. If the script prints
`ISSUES_ALLOWED=0` or `PRS_ALLOWED=0`, or exits non-zero, stop filing and
report what you would have filed in your final message instead.

## Before filing anything

1. **Kill switch.** If any open issue carries the label `bot-pause`, file nothing
   and open no PRs. `bot-quota.sh` checks this for you.
2. **Deduplicate.** Search open *and recently closed* issues and PRs for the same
   file, function, symptom, or root cause:
   `gh api -X GET search/issues -f q='repo:OWNER/REPO is:issue <keywords>'` and the
   same with `is:pr` (the search API requires one of the two).
   If a match exists, add a comment with new evidence (only if it is genuinely new)
   instead of filing. Never reopen an issue a human closed.
3. **One issue per root cause.** Five call sites with the same missing check is
   one issue listing all five, not five issues.
4. **Batch related findings.** Several small problems in the same module and area
   go into one issue with a checklist.
5. **Confidence bar.** File a standalone issue only if you are confident it is real
   and you can point to file and line and explain the impact. Anything else
   (style nits, "might be", taste) goes into your summary issue.
6. **Empty or tiny repo.** If there is little or no code in your lane, say so in
   your report and file nothing. Do not invent findings to fill a quota.

## Issue format

- Title: `[bot:<area>] <concise problem>` e.g. `[bot:security] SQL built by string concat in users/repo.py`
- Labels: `bot-filed`, `agent:<agent-name>`, and one of `severity:high|medium|low`
- Body sections: **Summary**, **Evidence** (file:line links, snippets), **Impact**,
  **Suggested fix**, **Confidence** (high/medium), and a footer
  `_Filed by the <agent-name> reviewer agent._`
- Summary issue title: `[bot:<area>] Low-confidence findings and nitpicks`,
  labels `bot-filed`, `bot-summary`, `agent:<agent-name>`. Create it once; afterwards
  append a dated comment per run.

## Fixing in worktrees

- Fix only issues in your own lane, filed by you or another agent, or labeled
  `bot-fix-ok` by a human. Skip issues a human is assigned to or has commented
  "not now" on.
- One worktree per fix, one fix per PR:
  ```
  git fetch origin main
  git worktree add ../wt-<agent>-<issue> -b bot/<agent>/<issue>-<slug> origin/main
  ```
- Keep the diff minimal and on-topic. No drive-by reformatting outside the change.
- Run the project's existing lint/test/build commands in the worktree. Do not open
  a PR that fails them; do not skip, delete, or weaken tests to get green.
- Commit, `git push -u origin bot/<agent>/<issue>-<slug>`, then open the PR:
  - Title: `[bot:<area>] <what it fixes>`
  - Body: `Fixes #<issue>`, what changed, how it was verified,
    footer `_Opened by the <agent-name> reviewer agent._`
  - Labels: `bot-filed`, `agent:<agent-name>`
- Never push to `main`, never force-push, never merge or approve your own PR,
  never touch another agent's or a human's branch.
- When finished: `git worktree remove ../wt-<agent>-<issue>`.

## Final report (every run)

End every run with a short report: what you reviewed, issues filed (links),
existing issues you commented on, PR opened (link), findings you skipped because
of limits or ownership, and current quota numbers.

## How to run them (for the human or coordinator)

- Run **one agent at a time**, or stagger them (e.g. one or two per day). Do not
  launch all six at once on the same area: they will race on the dedupe search
  and the shared 24 h cap.
- Suggested order for a new codebase: `security-reviewer`, `backend-reviewer`,
  `frontend-reviewer`, `devops-reviewer`, `quality-reviewer`, `refactor-reviewer`
  (refactors last, so they don't conflict with bug fixes).
- Scope a run when you can: "Use the security-reviewer agent on `src/api/`."
- Pause all of them instantly by opening an issue with the label `bot-pause`.
  Close it to resume.
- Review and merge bot PRs yourself. While six bot PRs are open, the agents can
  file but cannot open more PRs.
