#!/bin/sh
# bump-versions.sh — auto-increment the backend/frontend build counters from
# the staged file list, and stage the bumped files into the same commit.
#
# backend/VERSION and frontend/VERSION are plain integers, one per line,
# owned by this script — never edit them by hand. The numbers are baked into
# the builds (Go ldflags / Vite define) and exposed via GET /api/config, so
# the client can tell a stale bundle or an old server apart without guessing.
#
# Trigger: any staged path under backend/ (except backend/VERSION itself)
# bumps backend/VERSION; same for frontend/. Docs, CI config and other
# top-level files bump nothing. A commit staged with --no-verify skips the
# bump; the next regular commit re-syncs the counter (monotonicity holds,
# numbers may skip).
#
# Usage: bump-versions.sh [--check] (exit 0/1 without writing, for CI)
# Exit status is always 0 unless git itself fails: a version bump must never
# block a commit for unrelated reasons.
set -u

ROOT="$(git rev-parse --show-toplevel 2>/dev/null)" || exit 0
CHECK=0
if [ "${1:-}" = "--check" ]; then
	CHECK=1
fi

bump_if_touched() {
	# $1 = directory prefix (backend|frontend), $2 = VERSION file (relative)
	dir="$1"
	file="$2"
	if git -C "$ROOT" diff --cached --name-only --diff-filter=ACMRT -- "$dir" 2>/dev/null |
		grep -v -x "$file" |
		grep -q .; then
		if [ "$CHECK" -eq 1 ]; then
			echo "$file"
			return 0
		fi
		current=0
		if [ -f "$ROOT/$file" ]; then
			current="$(cat "$ROOT/$file" 2>/dev/null || echo 0)"
		fi
		case "$current" in
		'' | *[!0-9]*) current=0 ;;
		esac
		printf '%s\n' "$((current + 1))" >"$ROOT/$file"
		git -C "$ROOT" add -- "$file"
	fi
}

bump_if_touched backend backend/VERSION
bump_if_touched frontend frontend/VERSION
