#!/usr/bin/env bash
# One isolated worktree per task: its own branch, .env, port and database.
#
#   scripts/worktree.sh create <task-id> <short-name> <person A|B> <path>...
#   scripts/worktree.sh remove <task-id>
#
# `create` claims the paths first (see scripts/claim.sh) and stops if another
# task holds them. Worktrees live in .claude/worktrees/ (gitignored).
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
main_root=$(cd "$(git rev-parse --git-common-dir)/.." && pwd)
wt_root="$main_root/.claude/worktrees"
DB_ADMIN_URL="${DB_ADMIN_URL:-postgres://postgres:postgres@localhost:5432/postgres}"

die() { echo "worktree: $*" >&2; exit 2; }
slug() { echo "$1" | tr '[:upper:]' '[:lower:]' | tr -c 'a-z0-9\n' '_' | sed 's/_*$//'; }

run_sql() {  # run one SQL statement against the local Postgres, however it is available
  local out
  if command -v psql >/dev/null 2>&1 && out=$(psql "$DB_ADMIN_URL" -q -c "$1" 2>&1 || true) && ! grep -q 'could not\|Connection refused\|failed' <<<"$out"; then
    return 0
  fi
  if [ -f "$main_root/docker-compose.yml" ] && docker compose -f "$main_root/docker-compose.yml" exec -T db psql -U postgres -q -c "$1" >/dev/null 2>&1; then
    return 0
  fi
  echo "worktree: could not reach Postgres (start it with 'docker compose up -d db'). Run this yourself later:  $1" >&2
}

cmd="${1:-}"; shift || true
case "$cmd" in
  create)
    [ $# -ge 4 ] || die "usage: create <task-id> <short-name> <person A|B> <path>..."
    id=$1; name=$2; person=$3; shift 3
    branch="task/$id-$name"
    dir="$wt_root/$id-$name"
    [ ! -e "$dir" ] || die "$dir already exists"
    "$here/claim.sh" claim "$id" "$person" "$@"
    git -C "$main_root" fetch -q origin main
    git -C "$main_root" worktree add -q -b "$branch" "$dir" origin/main
    db="triago_$(slug "$id")"
    port=$((3100 + $(printf '%s' "$id" | cksum | cut -d' ' -f1) % 800))
    src="$main_root/.env"; [ -f "$src" ] || src="$dir/.env.example"
    cp "$src" "$dir/.env"
    url="postgres://postgres:postgres@localhost:5432/$db"
    grep -q '^DATABASE_URL=.\+' "$dir/.env" && url=$(sed -n 's/^DATABASE_URL=//p' "$dir/.env" | head -1 | sed -E "s#/[^/?]+(\?.*)?\$#/$db\1#")
    sed -i -E "s#^DATABASE_URL=.*#DATABASE_URL=$url#; s#^PORT=.*#PORT=$port#" "$dir/.env"
    run_sql "CREATE DATABASE $db"
    if   [ -f "$dir/package-lock.json" ]; then (cd "$dir" && npm ci --silent)
    elif [ -f "$dir/package.json" ];      then (cd "$dir" && npm install --silent)
    else echo "worktree: no package.json yet (Phase 0 task 0.3), skipping install"; fi
    printf 'worktree ready\n  path   %s\n  branch %s\n  port   %s\n  db     %s\n' "$dir" "$branch" "$port" "$db" ;;
  remove)
    [ $# -eq 1 ] || die "usage: remove <task-id>"
    id=$1
    dir=$(ls -d "$wt_root/$id"-* 2>/dev/null | head -1 || true)
    [ -n "$dir" ] || die "no worktree for $id"
    git -C "$main_root" worktree remove --force "$dir"
    git -C "$main_root" branch -d "task/$(basename "$dir")" 2>/dev/null || echo "worktree: branch kept (not merged yet)"
    run_sql "DROP DATABASE IF EXISTS triago_$(slug "$id")"
    "$here/claim.sh" release "$id"
    echo "worktree: removed $id" ;;
  *) die "usage: worktree.sh create|remove ..." ;;
esac
