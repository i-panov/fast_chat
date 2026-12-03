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

config=/tmp/turnserver.conf
umask 077
cp /etc/coturn/turnserver.conf "$config"
printf '\nstatic-auth-secret=%s\n' "$TURN_SECRET" >>"$config"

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
	[ -n "$ip" ] || continue
	[ "$ip" = "127.0.0.1" ] && continue
	set -- "$@" --listening-ip="$ip"
done
IFS=$old_ifs

exec turnserver "$@"
