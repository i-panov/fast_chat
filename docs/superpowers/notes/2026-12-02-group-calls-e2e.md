# Group call E2E (2026-12-02)

Status: passing. 3/3 opt-in tests are green against a real LiveKit SFU.

## Harness

- `frontend/e2e/group-calls.e2e.ts` — registration, group creation, UI join,
  card/banner/count, leave/rekey, ended card, local-only guard and the
  unsupported-browser screen.
- `frontend/playwright.groupcalls.config.ts` — opt-in config; backend on 8082,
  Vite on 5176, LiveKit enabled. The default config ignores this spec.
- `frontend/e2e/group-calls.compose.yml` + `group-calls.livekit.yaml` — dev SFU.
  LiveKit runs on the bridge network; its webhook points at
  `host.containers.internal:8099`.
- `frontend/e2e/livekit-webhook-proxy.mjs` — tiny relay `8099 → 127.0.0.1:8082`.
  This keeps the backend on loopback (a wildcard bind requires a public domain)
  while still letting the container deliver signed webhooks.

Run:

```bash
cd frontend
docker compose -f e2e/group-calls.compose.yml up -d
npx playwright test --config=playwright.groupcalls.config.ts
docker compose -f e2e/group-calls.compose.yml down
```

## Result

```
3 passed (29.0s)
```

- `two members join, one leaves, and the last leave ends the card` — media,
  E2EE, participant count, leave and `room_finished` webhook.
- `a group with a remote member disables the call button` — `group-call-not-local`.
- `a browser without encoded transforms refuses to join` — no call is created.

The run exposed and fixed two real client bugs:

1. `useSse` only listened to an explicit `jsonEvents` list; `group_call_*` was
   missing, so the client never saw key/state events. The list now includes
   started/updated/ended/key.
2. The started SSE event and the `participant_joined` webhook could trigger two
   parallel rekeys; the loser got 409 and wrongly left the call. Rekeys are now
   serialized, only run on real updates while active, and a 409 adopts the
   winning key instead of dropping the call.

Gate 0 (`livekit-e2ee-spike.spike.ts`) also passes against the same SFU.

## 2026-12-03: review-fix run

The suite now asserts decoded frames (`videoWidth > 0`) and
`data-encrypted="true"` for both local and remote video. Three regressions it
caught and the fixes:

1. Envelope pinning used the recipient `keyId`, so the second publisher looked
   like an identity swap and the client left the call. Envelopes now carry a
   signed `senderId`, membership is checked, and the identity is pinned by the
   sender.
2. `videoParticipantIds` was only refreshed at the end of `join`, so a remote
   participant that arrived later stayed an avatar. The manager listener now
   refreshes the tile list on every topology change.
3. The unsupported-browser test clicked a disabled button whose accessible name
   is the explanation; it now asserts the disabled state and the banner. A
   transient single-node `no available nodes` answer during signaling is
   retried once with the same token (never retried for `e2eeUnsupported`).

Results: opt-in group e2e 3/3, default e2e 15/15, vitest 1107, backend
`-race`, `make lint` — green.

## Follow-up

- Manual desktop/mobile/Safari checklist remains mandatory.
