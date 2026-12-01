#!/usr/bin/env bash
# Deep static analysis of every Python module with CodeQL: the Python SDK,
# the Hermes plugin and the wiki tooling. Emits SARIF to .codeql/sarif/.
# Python is extracted without a build.
#
# Usage: scripts/codeql-python.sh          # recreate DB, analyze
#        scripts/codeql-python.sh analyze # keep existing DB, re-analyze
set -euo pipefail

CODEQL="${CODEQL:-${HOME}/Apps/codeql/codeql}"
PACKS="${CODEQL_PACKS:-${HOME}/.cache/codeql-packs}"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DB="${ROOT}/.codeql/python"
SARIF="${ROOT}/.codeql/sarif/python.sarif"

mkdir -p "${PACKS}" "$(dirname "${SARIF}")"

echo ">> [codeql] ensuring python query pack"
"${CODEQL}" pack download codeql/python-queries:python-code-scanning --dir="${PACKS}" >/dev/null

shopt -s nullglob
SUITE=("${PACKS}"/python-queries/*/codeql-suites/python-code-scanning.qls)
SUPPRESSIONS=("${PACKS}"/python-queries/*/AlertSuppression.ql)
shopt -u nullglob
if ((${#SUITE[@]} == 0)); then
	echo "!! [codeql] python query suite not found under ${PACKS}" >&2
	exit 1
fi
SUITE_PATH="${SUITE[0]}"

if [[ "${1:-}" != "analyze" ]]; then
	echo ">> [codeql] creating Python database (all Python modules)"
	rm -rf "${DB}"
	"${CODEQL}" database create "${DB}" \
		--language=python \
		--source-root="${ROOT}" \
		--codescanning-config="${ROOT}/.github/codeql/codeql-config.yml" \
		--search-path="${PACKS}"
fi

echo ">> [codeql] running ${SUITE_PATH}"
# The alert-suppression query is not part of the code-scanning suite; run it
# alongside so inline `# codeql[<query-id>]` suppressions are honored.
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
