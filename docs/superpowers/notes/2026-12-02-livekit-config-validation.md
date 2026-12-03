# LiveKit config validation (2026-12-02)

Status: the deployed config is accepted by `livekit/livekit-server:v1.13.11`
and the server reaches the RTC startup path.

## Command

```bash
podman run -d --name lkcheck \
  -v "$PWD/deploy/livekit/config.yaml:/etc/livekit/config.yaml:ro" \
  -e LIVEKIT_KEYS="fastchat: 0123456789abcdef0123456789abcdef" \
  livekit/livekit-server:v1.13.11 --config /etc/livekit/config.yaml
podman logs lkcheck
podman rm -f lkcheck
```

## Result

```
INFO  livekit  routing/interfaces.go:181  using single-node routing
INFO  livekit  rtcconfig/ip.go:221  found external IP via STUN
```

The process stays running, so `room.*`, `rtc.*`, `keys` and `webhook.*` parse
with the pinned image. With `--network none` the only failure is the STUN
lookup for `use_external_ip`, which is expected without egress:

```
could not validate RTC config: could not resolve external IP: ... lookup
stun1.l.google.com ... connection refused
```

## Follow-up

- This validates configuration syntax and types, not media flow. The E2EE
  media path is covered by Gate 0 and the later end-to-end task.
- LAN-only deployments should set `use_external_ip: false` or `rtc.node_ip`;
  otherwise the advertised candidate is the public STUN address.
