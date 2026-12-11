#!/usr/bin/env bash
# Maestro smoke suite for the web client (Maestro web support is in beta).
#
# Playwright stays the primary web suite: it owns network control, fixtures and
# multi-context work. Maestro is the layer that also runs on Android/iOS, so
# these flows are written to survive the move into a native shell: they drive
# the UI through text and accessibility labels only, never through DOM hooks.
#
# The script boots a throwaway backend and dev server, so a run never touches
# the developer database and can be repeated without cleanup.
#
# Usage: scripts/maestro-e2e.sh [flow-file...]
#   maestroe2e defaults to every flow under frontend/maestro/web.
#
# Environment:
#   MAESTRO_BACKEND_PORT / MAESTRO_FRONTEND_PORT  ports (default 8081 / 5174)
#   MAESTRO                                     maestro binary (default: PATH)
#   MAESTRO_OPTS                                extra JVM options, e.g.
#                                               -Duser.home=/tmp/maestro-home
#                                               to keep the CLI's cache out of
#                                               $HOME (useful in CI/sandboxes)
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BACKEND_PORT="${MAESTRO_BACKEND_PORT:-8081}"
FRONTEND_PORT="${MAESTRO_FRONTEND_PORT:-5174}"
BACKEND="http://localhost:${BACKEND_PORT}"
FRONTEND="http://localhost:${FRONTEND_PORT}"
MAESTRO="${MAESTRO:-maestro}"

WORK="$(mktemp -d)"
DB="${WORK}/e2e.db"
UPLOADS="${WORK}/uploads"
mkdir -p "${UPLOADS}"

port_busy() {
	local port=$1
	ss -ltn 2>/dev/null | awk -v want=":${port}$" '$4 ~ want { found = 1 } END { exit !found }'
}

cleanup() {
	local status=$?
	# Each server runs in its own process group (setsid), because killing the
	# launcher is not enough: `go run` leaves the compiled binary and `npx`
	# leaves node holding the port, and the next run would attach to them.
	kill -TERM -- "-${BACKEND_PID:-0}" "-${FRONTEND_PID:-0}" 2>/dev/null || true
	wait "${BACKEND_PID:-}" "${FRONTEND_PID:-}" 2>/dev/null || true
	# Ports must be free before the next run: wait briefly for the group kill
	# to land instead of racing it.
	for _ in $(seq 1 20); do
		if ! port_busy "${BACKEND_PORT}" && ! port_busy "${FRONTEND_PORT}"; then
			break
		fi
		sleep 0.5
	done
	# A failed run is the one worth diagnosing, so keep its server logs. A
	# green run leaves nothing behind.
	if [ "${status}" -ne 0 ]; then
		local keep
		keep="${ROOT}/frontend/maestro/.artifacts/$(date +%Y%m%d-%H%M%S)"
		mkdir -p "${keep}"
		cp "${WORK}"/*.log "${keep}/" 2>/dev/null || true
		echo ">> [maestro] logs kept in ${keep}" >&2
	fi
	rm -rf "${WORK}"
	exit "${status}"
}
trap cleanup EXIT INT TERM

command -v "${MAESTRO}" >/dev/null 2>&1 || {
	echo "maestro not found; install it from https://maestro.dev" >&2
	echo "set MAESTRO=/path/to/maestro to point at a local binary" >&2
	exit 1
}
command -v go >/dev/null 2>&1 || {
	echo "go not found; the smoke suite boots the real backend" >&2
	exit 1
}
command -v npx >/dev/null 2>&1 || {
	echo "npx not found; the smoke suite boots the real dev server" >&2
	exit 1
}

# A foreign server on these ports would silently answer the flow with another
# database (the failure mode is a confusing "registration failed"), so refuse
# to run instead of attaching to it.
for url in "${BACKEND}/api/config" "${FRONTEND}/"; do
	if curl -sf "${url}" >/dev/null 2>&1; then
		echo ">> [maestro] ${url} is already serving; stop it or set" >&2
		echo ">> MAESTRO_BACKEND_PORT / MAESTRO_FRONTEND_PORT to other ports" >&2
		exit 1
	fi
done

# Job control gives every background job its own process group, so cleanup
# can kill the server *and* its children with a single negative PID.
set -m

echo ">> [maestro] starting backend on ${BACKEND}"
(
	cd "${ROOT}/backend"
	GOCACHE="${GOCACHE:-${WORK}/gocache}" \
		FASTCHAT_HOST=localhost \
		FASTCHAT_PORT="${BACKEND_PORT}" \
		FASTCHAT_DB_PATH="${DB}" \
		FASTCHAT_UPLOADS_DIR="${UPLOADS}" \
		FASTCHAT_CORS_ORIGIN="${FRONTEND}" \
		FASTCHAT_SEND_CODE_LIMIT=1000 \
		FASTCHAT_VERIFY_CODE_LIMIT=1000 \
		FASTCHAT_REGISTER_LIMIT=1000 \
		FASTCHAT_GENERAL_RATE_LIMIT=10000 \
		FASTCHAT_TOKEN_EXPIRY=168h \
		go run . --config=../config/dev.yaml >"${WORK}/backend.log" 2>&1
) &
BACKEND_PID=$!

echo ">> [maestro] starting dev server on ${FRONTEND}"
(
	cd "${ROOT}/frontend"
	VITE_API_PROXY="${BACKEND}" npx vite --port "${FRONTEND_PORT}" --strictPort \
		>"${WORK}/frontend.log" 2>&1
) &
FRONTEND_PID=$!
set +m

wait_for() {
	local url=$1 log=$2
	for _ in $(seq 1 180); do
		if curl -sf "${url}" >/dev/null 2>&1; then
			return 0
		fi
		sleep 1
	done
	echo ">> [maestro] timed out waiting for ${url}; last log lines:" >&2
	tail -n 30 "${log}" >&2 || true
	return 1
}

wait_for "${BACKEND}/api/config" "${WORK}/backend.log"
# The dev server answers / before it has compiled the entry point, so wait for
# the module itself: otherwise the flow opens a blank page.
wait_for "${FRONTEND}/src/main.tsx" "${WORK}/frontend.log"

FLOWS=("$@")
if ((${#FLOWS[@]} == 0)); then
	mapfile -t FLOWS < <(find "${ROOT}/frontend/maestro/web" -name '*.yaml' | sort)
fi

EMAIL="maestro-$(date +%s)@e2e.local"
echo ">> [maestro] running ${#FLOWS[@]} flow(s) as ${EMAIL}"
"${MAESTRO}" -p web test --headless \
	-e "APP_URL=${FRONTEND}" \
	-e "EMAIL=${EMAIL}" \
	"${FLOWS[@]}"
