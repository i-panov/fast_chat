#!/usr/bin/env bash
# Maestro smoke suite for the React Native Android dev build.
#
# The web smoke boots a throwaway backend + Vite dev server. The Android flow
# does the same for the backend, starts Metro for the Expo dev client, installs
# the debug APK on the already-running emulator/device and drives the app
# through the same real registration + first-message path.
#
# Usage: scripts/maestro-android-e2e.sh [flow-file...]
#   Defaults to every flow under mobile/maestro/android.
#
# Environment:
#   MAESTRO_BACKEND_PORT  backend port (default 8080; must match the app build)
#   MAESTRO_METRO_PORT    Metro port (default 8081)
#   MAESTRO_MOBILE_APK    debug APK (default mobile/android/app/build/outputs/apk/debug/app-debug.apk)
#   MAESTRO_UDID          device serial passed to `maestro --udid` (optional)
#   MAESTRO               maestro binary (default: PATH)
#   ADB                   adb binary (default: PATH)
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BACKEND_PORT="${MAESTRO_BACKEND_PORT:-8080}"
METRO_PORT="${MAESTRO_METRO_PORT:-8081}"
BACKEND="http://localhost:${BACKEND_PORT}"
MAESTRO="${MAESTRO:-maestro}"
ADB="${ADB:-adb}"
APK="${MAESTRO_MOBILE_APK:-${ROOT}/mobile/android/app/build/outputs/apk/debug/app-debug.apk}"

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
	kill -TERM -- "-${BACKEND_PID:-0}" "-${METRO_PID:-0}" 2>/dev/null || true
	wait "${BACKEND_PID:-}" "${METRO_PID:-}" 2>/dev/null || true
	"${ADB}" reverse --remove "tcp:${METRO_PORT}" >/dev/null 2>&1 || true
	for _ in $(seq 1 20); do
		if ! port_busy "${BACKEND_PORT}" && ! port_busy "${METRO_PORT}"; then
			break
		fi
		sleep 0.5
	done
	if [ "${status}" -ne 0 ]; then
		local keep
		keep="${ROOT}/mobile/maestro/.artifacts/$(date +%Y%m%d-%H%M%S)"
		mkdir -p "${keep}"
		cp "${WORK}"/*.log "${keep}/" 2>/dev/null || true
		echo ">> [maestro:android] logs kept in ${keep}" >&2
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
command -v "${ADB}" >/dev/null 2>&1 || {
	echo "adb not found; install Android platform-tools" >&2
	exit 1
}
command -v go >/dev/null 2>&1 || {
	echo "go not found; the smoke suite boots the real backend" >&2
	exit 1
}
command -v npx >/dev/null 2>&1 || {
	echo "npx not found; the smoke suite boots Metro" >&2
	exit 1
}
if [ ! -f "${APK}" ]; then
	echo "Android debug APK not found: ${APK}" >&2
	echo "Build it with: cd mobile && npx expo run:android --no-bundler" >&2
	echo "or set MAESTRO_MOBILE_APK=/path/to/app-debug.apk" >&2
	exit 1
fi
if ! "${ADB}" get-state >/dev/null 2>&1; then
	echo "no Android device/emulator connected; start an emulator first" >&2
	exit 1
fi

if port_busy "${BACKEND_PORT}"; then
	echo ">> [maestro:android] port ${BACKEND_PORT} is already serving; stop it or set MAESTRO_BACKEND_PORT" >&2
	exit 1
fi
if port_busy "${METRO_PORT}"; then
	echo ">> [maestro:android] port ${METRO_PORT} is already serving; stop it or set MAESTRO_METRO_PORT" >&2
	exit 1
fi

set -m

echo ">> [maestro:android] starting backend on ${BACKEND}"
(
	cd "${ROOT}/backend"
	GOCACHE="${GOCACHE:-${WORK}/gocache}" \
		GOTOOLCHAIN="${GOTOOLCHAIN:-auto}" \
		FASTCHAT_HOST=localhost \
		FASTCHAT_PORT="${BACKEND_PORT}" \
		FASTCHAT_DB_PATH="${DB}" \
		FASTCHAT_UPLOADS_DIR="${UPLOADS}" \
		FASTCHAT_CORS_ORIGIN="http://localhost:5173" \
		FASTCHAT_SEND_CODE_LIMIT=1000 \
		FASTCHAT_VERIFY_CODE_LIMIT=1000 \
		FASTCHAT_REGISTER_LIMIT=1000 \
		FASTCHAT_GENERAL_RATE_LIMIT=10000 \
		FASTCHAT_TOKEN_EXPIRY=168h \
		go run . --config=../config/dev.yaml >"${WORK}/backend.log" 2>&1
) &
BACKEND_PID=$!

echo ">> [maestro:android] starting Metro on ${METRO_PORT}"
(
	cd "${ROOT}/mobile"
	EXPO_NO_TELEMETRY=1 npx expo start --dev-client --port "${METRO_PORT}" --localhost >"${WORK}/metro.log" 2>&1
) &
METRO_PID=$!

set +m

wait_for() {
	local url=$1 log=$2
	for _ in $(seq 1 180); do
		if curl -sf "${url}" >/dev/null 2>&1; then
			return 0
		fi
		sleep 1
	done
	echo ">> [maestro:android] timed out waiting for ${url}; last log lines:" >&2
	tail -n 30 "${log}" >&2 || true
	return 1
}

wait_for "${BACKEND}/api/config" "${WORK}/backend.log"
wait_for "http://localhost:${METRO_PORT}/status" "${WORK}/metro.log"

echo ">> [maestro:android] installing ${APK}"
"${ADB}" install -r "${APK}" >/dev/null
# Reverse must be in place before the dev client connects; reinstall can clear it.
"${ADB}" reverse "tcp:${METRO_PORT}" "tcp:${METRO_PORT}" >/dev/null
"${ADB}" reverse --list | grep -q "tcp:${METRO_PORT}" || {
	echo ">> [maestro:android] adb reverse for tcp:${METRO_PORT} is not registered" >&2
	exit 1
}

FLOWS=("$@")
if ((${#FLOWS[@]} == 0)); then
	mapfile -t FLOWS < <(find "${ROOT}/mobile/maestro/android" -name '*.yaml' | sort)
fi

EMAIL="maestro-android-$(date +%s)@e2e.local"
DEV_URL="exp+fast-chat://expo-development-client/?url=http%3A%2F%2Flocalhost%3A${METRO_PORT}"
MAESTRO_ARGS=(-p android test)
if [ -n "${MAESTRO_UDID:-}" ]; then
	MAESTRO_ARGS+=(--udid "${MAESTRO_UDID}")
fi

echo ">> [maestro:android] running ${#FLOWS[@]} flow(s) as ${EMAIL}"
"${MAESTRO}" "${MAESTRO_ARGS[@]}" \
	-e "EMAIL=${EMAIL}" \
	-e "DEV_URL=${DEV_URL}" \
	"${FLOWS[@]}"
