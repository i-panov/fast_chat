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
# bumps backend/VERSION; any path under frontend/ or packages/shared/ bumps
# frontend/VERSION because the shared package is bundled into the web client.
# Additions, edits, deletions and renames all count. Docs, CI config and
# other top-level files bump nothing.
# A commit staged with --no-verify skips the bump; the next regular commit
# re-syncs the counter (monotonicity holds, numbers may skip).
#
# Usage: bump-versions.sh [--check]
#   --check prints the files that would bump and writes nothing (CI use).
#
# A corrupted counter (non-numeric content) is a hard error: silently
# resetting it to 0 would break the monotonicity the scheme relies on.
set -u

ROOT="$(git rev-parse --show-toplevel 2>/dev/null)" || {
	echo "bump-versions: not inside a git repository" >&2
	exit 1
}

CHECK=0
if [ "${1:-}" = "--check" ]; then
	CHECK=1
fi

bump_if_touched() {
	# $1 = VERSION file (relative), remaining args = directory prefixes
	file="$1"
	shift
	if ! git -C "$ROOT" diff --cached --name-only --diff-filter=ACDMRT -- "$@" 2>/dev/null |
		grep -v -x "$file" |
		grep -q .; then
		return 0
	fi
	if [ "$CHECK" -eq 1 ]; then
		echo "$file"
		return 0
	fi
	current=1
	if [ -f "$ROOT/$file" ]; then
		current="$(cat "$ROOT/$file" 2>/dev/null || echo 1)"
	fi
	# Strip surrounding whitespace, then require plain decimal digits.
	current="$(printf '%s' "$current" | tr -d '[:space:]')"
	case "$current" in
	'' | *[!0-9]*)
		echo "bump-versions: $file holds a non-numeric value; fix it by hand" >&2
		exit 1
		;;
	esac
	# Strip leading zeros before the arithmetic: POSIX sh has no 10# prefix,
	# and a zero-padded "08" would otherwise be read as octal (or rejected).
	current="$(printf '%s' "$current" | sed 's/^0*//')"
	if [ -z "$current" ]; then
		current=0
	fi
	next=$((current + 1))
	printf '%s\n' "$next" >"$ROOT/$file"
	if ! git -C "$ROOT" add -- "$file"; then
		echo "bump-versions: could not stage $file" >&2
		exit 1
	fi
}

bump_if_touched backend/VERSION backend
bump_if_touched frontend/VERSION frontend packages/shared
