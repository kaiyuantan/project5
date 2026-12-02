#!/usr/bin/env bash
# Report how many issues / PRs a reviewer agent may still open.
# Usage: scripts/bot-quota.sh <agent-name> [issues-filed-this-run]
# Prints KEY=VALUE lines. Exits 2 if the bots are paused, 3 on usage/API error.
# Uses only `gh api` (REST) so it works in any environment where gh is authenticated.
set -euo pipefail

AGENT="${1:-}"
RUN_FILED="${2:-0}"
if [[ -z "$AGENT" ]]; then
  echo "usage: $0 <agent-name> [issues-filed-this-run]" >&2
  exit 3
fi

MAX_ISSUES_PER_RUN=3
MAX_ISSUES_24H=10
MAX_PRS_PER_AGENT=1
MAX_PRS_TOTAL=6

remote_url="$(git config --get remote.origin.url)"
REPO="$(sed -E 's#(\.git)?$##; s#^.*github\.com[:/]##; s#^.*/git/##' <<<"$remote_url")"
if [[ "$REPO" != */* ]]; then
  echo "could not work out OWNER/REPO from $remote_url" >&2
  exit 3
fi

count() {
  gh api -X GET search/issues -f q="repo:$REPO $1" --jq '.total_count'
}

SINCE="$(date -u -d '24 hours ago' +%Y-%m-%dT%H:%M:%SZ 2>/dev/null \
  || date -u -v-24H +%Y-%m-%dT%H:%M:%SZ)"

# Make sure the shared labels exist (422 = already exists, ignore).
for label in bot-filed bot-summary bot-pause bot-fix-ok severity:high severity:medium severity:low "agent:$AGENT"; do
  gh api -X POST "repos/$REPO/labels" -f name="$label" -f color=ededed >/dev/null 2>&1 || true
done

paused="$(count 'is:issue is:open label:bot-pause')"
issues_24h="$(count "is:issue label:bot-filed -label:bot-summary created:>=$SINCE")"
prs_agent="$(count "is:pr is:open label:bot-filed label:agent:$AGENT")"
prs_total="$(count 'is:pr is:open label:bot-filed')"

min() { (( $1 < $2 )) && echo "$1" || echo "$2"; }
left_run=$(( MAX_ISSUES_PER_RUN - RUN_FILED ))
left_day=$(( MAX_ISSUES_24H - issues_24h ))
issues_allowed="$(min "$left_run" "$left_day")"
prs_allowed="$(min $(( MAX_PRS_PER_AGENT - prs_agent )) $(( MAX_PRS_TOTAL - prs_total )))"
(( issues_allowed < 0 )) && issues_allowed=0
(( prs_allowed < 0 )) && prs_allowed=0

if (( paused > 0 )); then
  issues_allowed=0
  prs_allowed=0
fi

cat <<OUT
REPO=$REPO
AGENT=$AGENT
PAUSED=$([[ $paused -gt 0 ]] && echo yes || echo no)
BOT_ISSUES_LAST_24H=$issues_24h/$MAX_ISSUES_24H
ISSUES_FILED_THIS_RUN=$RUN_FILED/$MAX_ISSUES_PER_RUN
OPEN_PRS_THIS_AGENT=$prs_agent/$MAX_PRS_PER_AGENT
OPEN_BOT_PRS_TOTAL=$prs_total/$MAX_PRS_TOTAL
ISSUES_ALLOWED=$issues_allowed
PRS_ALLOWED=$prs_allowed
OUT

(( paused > 0 )) && exit 2
exit 0
