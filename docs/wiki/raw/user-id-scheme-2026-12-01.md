# User identity scheme: `username:domain` and its limits (2026-12-01)

Source: `backend/store/users.go`, `backend/service/{federation,auth}.go`,
`backend/federation/federation.go`, `backend/model/types.go`,
`docs/wiki/raw/session-state-2026-11-30b.md` (state on 2026-12-01).

## Current shape

A user id is `username + ":" + serverDomain` (`CreateUserWithSession`). The same
string is the primary key everywhere: `users.id`, `messages.from_id`,
`chat_members`, `sessions`, `bots.user_id`, `files.owner_id`, `blocks`,
`read_statuses`, `reactions`, `threads`, `push`, `devices`.

Federation relies on the suffix:

- `UserIDBelongsToServer(userID, serverDomain)` splits on the first colon and
  compares the domain (`service/federation.go`);
- `RemoteServerFromID` does the same to route a request;
- a peer may only author messages whose id ends with the peer's domain
  (`SendFederatedMessage`), which gives free impersonation protection.

The root-bot rename migration (`fastchat_bot` → `root_bot`) rewrote the id in
18 tables in one transaction, which shows the real cost of changing a name that
is part of the id.

## Known limitations

- A human username cannot be changed without rewriting the id everywhere.
- A server domain change rewrites the id of every local user and breaks the
  federated references peers already stored.
- The domain and the nickname leak through every id (metadata exposure).
- The id is only as stable as DNS; a server rename is a migration event, not a
  configuration change.

## Options considered

**A. Keep `username:domain`.** Cheapest now; matches Matrix/ActivityPub. Cost:
username/domain are effectively frozen.

**B. UUID id + `users.server`.** `users.id` is a UUID; `username` and `server`
are attributes. Federation carries `{id, server}` and the receiver checks that
`server` equals the authenticated peer. Username and domain become editable
without touching history. Cost: every table, API, SDK and e2e changes; the
"who owns this id" check must move from the suffix to an explicit field; server
migration still needs peer coordination.

**C. Add `public_id` alongside the old id.** New references use the UUID, old
rows keep the composite id. No big-bang migration, but two identities coexist
and the old rows still cannot be renamed.

## Transition criteria (proposed)

Move to B only if at least one becomes a product requirement:

1. users must change their username;
2. the instance must change its public domain;
3. ids must stop carrying the nickname/domain for privacy.

Until then, A stays with the documented constraints: username immutable for
humans, bot username immutable, domain fixed at install time.
