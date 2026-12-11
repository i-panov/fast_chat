#!/bin/sh
# Fast Chat coturn entrypoint.
#
# coturn has no "secret from file" option, so append the secret to a
# container-private copy of the mounted config instead of passing it on the
# command line. Command-line arguments are world-readable through
# /proc/<pid>/cmdline, a config file is not.
set -eu

: "${TURN_SECRET:?TURN_SECRET is required (use: openssl rand -hex 32)}"
: "${TURN_EXTERNAL_IP:?TURN_EXTERNAL_IP is required}"
: "${TURN_RELAY_IP:?TURN_RELAY_IP is required}"

# A secret with shell metacharacters breaks coturn's config parser and can
# silently diverge from the value Fast Chat signs credentials with.
case "$TURN_SECRET" in
	*[!A-Za-z0-9]*)
		echo "TURN_SECRET must be alphanumeric; generate it with: openssl rand -hex 32" >&2
		exit 1
		;;
esac

# Abuse limits. They are defaults, not policy: override any of them in
# docker-compose.override.yml (or the environment) without editing the shared
# turnserver.conf. Zero means "unlimited" for the quota/bandwidth options;
# an empty TURN_STALE_NONCE disables the nonce lifetime.
: "${TURN_USER_QUOTA:=8}"
: "${TURN_TOTAL_QUOTA:=40}"
: "${TURN_MAX_BPS:=1000000}"
TURN_STALE_NONCE=${TURN_STALE_NONCE-600}

for value in "$TURN_USER_QUOTA" "$TURN_TOTAL_QUOTA" "$TURN_MAX_BPS" "$TURN_STALE_NONCE" "${TURN_BPS_CAPACITY:-}"; do
	if [ -z "$value" ]; then
		continue
	fi
	case "$value" in
		*[!0-9]*)
			echo "coturn limits must be non-negative integers; got: $value" >&2
			exit 1
			;;
	esac
done

config=/tmp/turnserver.conf
umask 077
cp /etc/coturn/turnserver.conf "$config"
{
	printf '\nstatic-auth-secret=%s\n' "$TURN_SECRET"
	printf 'user-quota=%s\n' "$TURN_USER_QUOTA"
	printf 'total-quota=%s\n' "$TURN_TOTAL_QUOTA"
	printf 'max-bps=%s\n' "$TURN_MAX_BPS"
	if [ -n "$TURN_STALE_NONCE" ]; then
		printf 'stale-nonce=%s\n' "$TURN_STALE_NONCE"
	fi
	if [ -n "${TURN_BPS_CAPACITY:-}" ]; then
		printf 'bps-capacity=%s\n' "$TURN_BPS_CAPACITY"
	fi
} >>"$config"

# coturn whitelists the private part of external-ip=<public>/<private>, which
# would let the relay reach the host's own LAN address despite
# denied-peer-ip. Pass the public part only; coturn maps it to --relay-ip at
# startup.
external_ip=${TURN_EXTERNAL_IP%%/*}

set -- -c "$config" \
	--external-ip="$external_ip" \
	--relay-ip="$TURN_RELAY_IP" \
	--listening-ip=127.0.0.1

# Listen only on the given address(es), comma-separated. Without the
# variable, coturn's own default would open every interface including the
# Docker bridge gateways, so fall back to the relay address.
listen_ips=${TURN_LISTEN_IP:-$TURN_RELAY_IP}
old_ifs=$IFS
IFS=','
for ip in $listen_ips; do
	ip=$(printf '%s' "$ip" | tr -d '[:space:]')
	if [ -z "$ip" ] || [ "$ip" = "127.0.0.1" ]; then
		continue
	fi
	set -- "$@" --listening-ip="$ip"
done
IFS=$old_ifs

exec turnserver "$@"
