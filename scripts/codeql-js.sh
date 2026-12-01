#!/usr/bin/env bash
# Deep static analysis of every JavaScript/TypeScript module with CodeQL:
# the React frontend, the TypeScript SDK and the DeepSeek Harness integration.
# Emits SARIF to .codeql/sarif/. The JS/TS extractor needs no build.
#
# Usage: scripts/codeql-js.sh          # recreate DB, analyze
#        scripts/codeql-js.sh analyze # keep existing DB, re-analyze
set -euo pipefail

CODEQL="${CODEQL:-${HOME}/Apps/codeql/codeql}"
PACKS="${CODEQL_PACKS:-${HOME}/.cache/codeql-packs}"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DB="${ROOT}/.codeql/javascript"
SARIF="${ROOT}/.codeql/sarif/javascript.sarif"

mkdir -p "${PACKS}" "$(dirname "${SARIF}")"

echo ">> [codeql] ensuring javascript query pack"
"${CODEQL}" pack download codeql/javascript-queries:javascript-code-scanning --dir="${PACKS}" >/dev/null

shopt -s nullglob
SUITE=("${PACKS}"/javascript-queries/*/codeql-suites/javascript-code-scanning.qls)
SUPPRESSIONS=("${PACKS}"/javascript-queries/*/AlertSuppression.ql)
shopt -u nullglob
if ((${#SUITE[@]} == 0)); then
	echo "!! [codeql] javascript query suite not found under ${PACKS}" >&2
	exit 1
fi
SUITE_PATH="${SUITE[0]}"

if [[ "${1:-}" != "analyze" ]]; then
	echo ">> [codeql] creating JS/TS database (all JS/TS modules)"
	rm -rf "${DB}"
	"${CODEQL}" database create "${DB}" \
		--language=javascript \
		--source-root="${ROOT}" \
		--codescanning-config="${ROOT}/.github/codeql/codeql-config.yml" \
		--build-mode=none \
		--search-path="${PACKS}"
fi

echo ">> [codeql] running ${SUITE_PATH}"
# The alert-suppression query is not part of the code-scanning suite; run it
# alongside so inline `// codeql[<query-id>]` suppressions are honored.
if (( ${#SUPPRESSIONS[@]} > 0 )); then
	"${CODEQL}" database analyze "${DB}" \
		--format=sarif-latest \
		--output="${SARIF}" \
		--search-path="${PACKS}" \
		--threads=0 \
		"${SUITE_PATH}" "${SUPPRESSIONS[0]}"
else
	"${CODEQL}" database analyze "${DB}" \
		--format=sarif-latest \
		--output="${SARIF}" \
		--search-path="${PACKS}" \
		--threads=0 \
		"${SUITE_PATH}"
fi

echo ">> done: ${SARIF}"