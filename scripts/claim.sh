#!/usr/bin/env bash
# File-claim system: a shared lock on files/folders so two agents (yours or your
# partner's) never edit the same file at the same time.
# Claims live on the `claims` branch of origin. A claim is a git push, and git
# rejects a push if someone else pushed first, so two people can't both win.
#
#   scripts/claim.sh claim <task-id> <person A|B> <path>...   take the files, or fail with who holds them
#   scripts/claim.sh release <task-id>                        give them back (do this after merge)
#   scripts/claim.sh list                                     show who holds what
set -euo pipefail

BRANCH=claims
REMOTE="${CLAIMS_REMOTE:-origin}"
url=$(git remote get-url "$REMOTE")
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
repo="$work/c"
tab=$'\t'

die() { echo "claim: $*" >&2; exit 2; }

sync() {
  rm -rf "$repo"
  if git ls-remote --exit-code --heads "$url" "$BRANCH" >/dev/null 2>&1; then
    git clone -q --branch "$BRANCH" --single-branch --depth 1 "$url" "$repo"
  else
    git init -q "$repo"
    git -C "$repo" checkout -q -b "$BRANCH"
  fi
  git -C "$repo" config user.name "$(git config user.name || echo claims)"
  git -C "$repo" config user.email "$(git config user.email || echo claims@localhost)"
  touch "$repo/claims.tsv"
}

# Two paths overlap if they are equal, or one is a folder containing the other.
overlaps() {
  local a="${1%/}" b="${2%/}"
  [[ "$a" == "$b" || "$a" == "$b"/* || "$b" == "$a"/* ]]
}

push() { git -C "$repo" push -q "$url" "HEAD:refs/heads/$BRANCH" 2>/dev/null; }

drop_task() { awk -F'\t' -v t="$1" '$1 != t' "$repo/claims.tsv" > "$repo/claims.new" && mv "$repo/claims.new" "$repo/claims.tsv"; }

cmd="${1:-}"; shift || true
case "$cmd" in
  claim)
    [ $# -ge 3 ] || die "usage: claim <task-id> <person A|B> <path>..."
    task=$1; person=$2; shift 2
    [[ "$task$person$*" != *"$tab"* ]] || die "no tabs allowed"
    for attempt in 1 2 3 4 5; do
      sync
      conflicts=""
      while IFS="$tab" read -r t p path _; do
        [ -n "${t:-}" ] && [ "$t" != "$task" ] || continue
        for want in "$@"; do
          if overlaps "$want" "$path"; then conflicts+="  $want  overlaps  $path  (task $t, person $p)"$'\n'; fi
        done
      done < "$repo/claims.tsv"
      if [ -n "$conflicts" ]; then
        echo "claim: CONFLICT, these files are held by another task:" >&2
        printf '%s' "$conflicts" >&2
        echo "Wait for that task, ask its owner, or split your task so it avoids these files." >&2
        exit 1
      fi
      drop_task "$task"
      now=$(date -u +%Y-%m-%dT%H:%M:%SZ)
      for want in "$@"; do printf '%s\t%s\t%s\t%s\n' "$task" "$person" "${want%/}" "$now" >> "$repo/claims.tsv"; done
      git -C "$repo" add claims.tsv
      git -C "$repo" commit -q -m "claim $task ($person)"
      if push; then echo "claim: $task holds: $*"; exit 0; fi
      sleep 1   # someone pushed first; re-read and re-check
    done
    die "could not push after 5 tries, run again" ;;
  release)
    [ $# -eq 1 ] || die "usage: release <task-id>"
    for attempt in 1 2 3 4 5; do
      sync
      before=$(wc -l < "$repo/claims.tsv")
      drop_task "$1"
      after=$(wc -l < "$repo/claims.tsv")
      [ "$before" != "$after" ] || { echo "claim: nothing held by $1"; exit 0; }
      git -C "$repo" add claims.tsv
      git -C "$repo" commit -q -m "release $1"
      if push; then echo "claim: released $1"; exit 0; fi
      sleep 1
    done
    die "could not push after 5 tries, run again" ;;
  list)
    sync
    if [ -s "$repo/claims.tsv" ]; then
      { printf 'TASK\tPERSON\tPATH\tSINCE\n'; cat "$repo/claims.tsv"; } | awk -F'\t' '{printf "%-8s %-7s %-45s %s\n", $1, $2, $3, $4}'
    else echo "no active claims"; fi ;;
  *) die "usage: claim.sh claim|release|list ..." ;;
esac
