#!/usr/bin/env bash
# Safety monitor for local load-test runs.
#
# It samples system memory, swap, load average, CPU busy %, OOM-kill counter and
# the RSS of the processes whose PIDs/PGIDs are listed in --pid-file. On a
# sustained dangerous condition it logs an ALERT, optionally terminates only
# those test process groups, and exits with status 2 so the caller/watcher is
# notified. It never kills unrelated processes.
set -euo pipefail

interval=2
min_avail_mb=2048
min_swap_free_mb=1024
max_load_per_core=1.5
max_rss_mb=0
breach_samples=2
timeout_sec=3600
kill_on_alert=0
pid_file=""
log_file=""

usage() {
	cat <<'EOF'
Usage: scripts/loadtest-monitor.sh [options]
  --interval N              sample interval seconds (default 2)
  --timeout N               stop monitoring after N seconds (default 3600)
  --min-avail-mb N          alert when MemAvailable < N MB (default 2048)
  --min-swap-free-mb N      alert when SwapFree < N MB (default 1024)
  --max-load-per-core F     alert when load1 > F * nproc (default 1.5)
  --max-rss-mb N            optional alert when watched RSS > N MB (0=off)
  --breach-samples N        consecutive breaches before alert (default 2)
  --pid-file FILE           file with one PID/PGID per line to watch/stop
  --log FILE                append metrics/alerts to FILE (also stderr)
  --kill-on-alert           TERM/KILL watched process groups on ALERT
EOF
}

while (($#)); do
	case "$1" in
	--interval) interval="$2"; shift 2 ;;
	--timeout) timeout_sec="$2"; shift 2 ;;
	--min-avail-mb) min_avail_mb="$2"; shift 2 ;;
	--min-swap-free-mb) min_swap_free_mb="$2"; shift 2 ;;
	--max-load-per-core) max_load_per_core="$2"; shift 2 ;;
	--max-rss-mb) max_rss_mb="$2"; shift 2 ;;
	--breach-samples) breach_samples="$2"; shift 2 ;;
	--pid-file) pid_file="$2"; shift 2 ;;
	--log) log_file="$2"; shift 2 ;;
	--kill-on-alert) kill_on_alert=1; shift ;;
	-h|--help) usage; exit 0 ;;
	*) echo "unknown option: $1" >&2; usage >&2; exit 64 ;;
	esac
done

if [ -n "$log_file" ]; then
	mkdir -p "$(dirname "$log_file")"
	: >"$log_file"
fi

log() {
	local line
	line="[$(date '+%F %T')] $*"
	printf '%s\n' "$line" >&2
	if [ -n "$log_file" ]; then
		printf '%s\n' "$line" >>"$log_file"
	fi
}

read_meminfo_mb() {
	local key=$1
	awk -v key="$key" '$1 == key ":" { printf "%d", $2 / 1024 }' /proc/meminfo
}

read_load1() {
	awk '{print $1}' /proc/loadavg
}

read_oom_kills() {
	awk '$1 == "oom_kill" {print $2; found=1} END {if (!found) print 0}' /proc/vmstat
}

read_cpu_ticks() {
	awk '/^cpu / { total = $2 + $3 + $4 + $5 + $6 + $7 + $8 + $9; idle = $5 + $6; printf "%d %d", total, idle }' /proc/stat
}

cpu_busy_pct() {
	local prev_total=$1 prev_idle=$2 cur_total=$3 cur_idle=$4
	awk -v pt="$prev_total" -v pi="$prev_idle" -v ct="$cur_total" -v ci="$cur_idle" \
		'BEGIN { dt = ct - pt; di = ci - pi; printf "%.1f", (dt > 0 ? 100 * (dt - di) / dt : 0) }'
}

watched_rss_mb() {
	if [ -z "$pid_file" ] || [ ! -f "$pid_file" ]; then
		printf '0'
		return
	fi
	local total=0 pid rss
	while read -r pid; do
		[ -n "$pid" ] || continue
		case "$pid" in *[!0-9]*) continue ;; esac
		rss=$(ps -o rss= -p "$pid" 2>/dev/null | awk '{print $1}')
		[ -n "$rss" ] || rss=0
		total=$((total + rss))
	done <"$pid_file"
	printf '%d' "$((total / 1024))"
}

stop_watched() {
	[ -n "$pid_file" ] && [ -f "$pid_file" ] || return 0
	local pid
	while read -r pid; do
		[ -n "$pid" ] || continue
		case "$pid" in *[!0-9]*) continue ;; esac
		if kill -0 -- "-$pid" 2>/dev/null; then
			kill -TERM -- "-$pid" 2>/dev/null || true
		elif kill -0 "$pid" 2>/dev/null; then
			kill -TERM "$pid" 2>/dev/null || true
		fi
	done <"$pid_file"
	sleep 2
	while read -r pid; do
		[ -n "$pid" ] || continue
		case "$pid" in *[!0-9]*) continue ;; esac
		if kill -0 -- "-$pid" 2>/dev/null; then
			kill -KILL -- "-$pid" 2>/dev/null || true
		elif kill -0 "$pid" 2>/dev/null; then
			kill -KILL "$pid" 2>/dev/null || true
		fi
	done <"$pid_file"
}

nproc_count=$(nproc 2>/dev/null || echo 1)
max_load=$(awk -v n="$nproc_count" -v f="$max_load_per_core" 'BEGIN {printf "%.2f", n * f}')
read -r prev_total prev_idle <<<"$(read_cpu_ticks)"
prev_oom=$(read_oom_kills)
started_at=$(date +%s)
breaches=0

log "monitor started interval=${interval}s mem_avail>=${min_avail_mb}MB swap_free>=${min_swap_free_mb}MB load1<=${max_load} oom=immediate pid_file=${pid_file:-none} kill_on_alert=${kill_on_alert}"

while true; do
	now=$(date +%s)
	elapsed=$((now - started_at))
	if ((elapsed > timeout_sec)); then
		log "monitor timeout after ${elapsed}s; no alert"
		exit 0
	fi

	avail=$(read_meminfo_mb MemAvailable)
	swap_free=$(read_meminfo_mb SwapFree)
	load1=$(read_load1)
	oom=$(read_oom_kills)
	rss=$(watched_rss_mb)
	read -r cur_total cur_idle <<<"$(read_cpu_ticks)"
	cpu=$(cpu_busy_pct "$prev_total" "$prev_idle" "$cur_total" "$cur_idle")

	reason=""
	if ((avail < min_avail_mb)); then
		reason="low_mem_available=${avail}MB<${min_avail_mb}MB"
	elif ((swap_free < min_swap_free_mb)); then
		reason="low_swap_free=${swap_free}MB<${min_swap_free_mb}MB"
	elif [ "$(awk -v l="$load1" -v m="$max_load" 'BEGIN{print (l > m) ? 1 : 0}')" = "1" ]; then
		reason="high_load1=${load1}>${max_load}"
	elif [ "$rss" -gt "$max_rss_mb" ] && [ "$max_rss_mb" -gt 0 ]; then
		reason="watched_rss=${rss}MB>${max_rss_mb}MB"
	fi
	oom_delta=$((oom - prev_oom))
	if ((oom_delta > 0)); then
		reason="oom_kill_detected=+${oom_delta}"
	fi

	log "avail=${avail}MB swap_free=${swap_free}MB load1=${load1} cpu_busy=${cpu}% watched_rss=${rss}MB oom_kills=${oom} breaches=${breaches}"

	if [ -n "$reason" ]; then
		breaches=$((breaches + 1))
		if [[ "$reason" == oom_kill_detected* ]] || ((breaches >= breach_samples)); then
			log "ALERT reason=${reason} (breaches=${breaches}/${breach_samples}); stopping test processes"
			if ((kill_on_alert)); then
				stop_watched
			fi
			exit 2
		fi
	else
		breaches=0
	fi

	prev_total=$cur_total
	prev_idle=$cur_idle
	prev_oom=$oom
	sleep "$interval"
done
