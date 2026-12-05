# Federated group calls Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Разрешить групповые E2EE-звонки LiveKit в группах, участники которых живут на разных серверах федерации.

**Architecture:** Комнату хостит сервер-владелец чата. Он хранит авторитетный `group_calls`, выдаёт JWT, принимает webhook и хранит ключи. Другие серверы держат лёгкую реплику звонка в БД, проксируют join/ключи владельцу, пересылают SSE своим клиентам и отправляют push своим офлайн-подписчикам. Состояние догоняется через существующий `SyncFederated` каждые 30 секунд.

**Tech Stack:** Go (chi/huma, GORM/SQLite, LiveKit server SDK), React 19 + Mantine + TanStack, LiveKit client SDK, E2EE на libsodium.

**Спека:** `docs/superpowers/specs/2026-12-04-federated-group-calls-design.md`.

> **Коммиты:** по `AGENTS.md` коммит выполняется только по явному разрешению пользователя. Шаги `Commit` ниже — подготовка; если разрешения нет, шаг пропускается, изменения остаются в рабочем дереве.

---

## File structure

Backend:

- `backend/federation/federation.go` — protocol v3.
- `backend/model/group_calls.go` — `OwnerServer`, `ParticipantIDs`, view field.
- `backend/service/chat.go` — `ChatView.HostedRemotely`.
- `backend/store/group_calls.go` — replica upsert, participant IDs, card upsert, delete.
- `backend/service/group_calls.go` — общий join, view/owner branching, busy, fan-out.
- `backend/service/group_calls_federated.go` — federal join/proxy/event/key helpers.
- `backend/service/group_calls_webhook.go` — сохранение participant IDs, federated started/updated/ended/key.
- `backend/service/federation.go` — `activeGroupCall` в `FederatedChatDTO` и `federatedChats`.
- `backend/service/federation_catchup.go` — применение активного звонка из дельты.
- `backend/transport/federated_group_calls.go` — новые federated routes.
- `backend/transport/federated.go` — регистрация.
- `backend/transport/errors.go` — новые коды ошибок.

Frontend:

- `frontend/src/types/api.ts` — `GroupCall.participantIds`, `Chat.hostedRemotely`.
- `frontend/src/calls/groupCallAvailability.ts` — чистое правило доступности.
- `frontend/src/calls/groupCallSession.ts` — новые коды ошибок.
- `frontend/src/hooks/useSseEvents.ts` — `startedByName`.
- `frontend/src/pages/ChatPage.tsx` — доступность и `enabled` для плашек.
- `frontend/src/components/call/CallSurfaces.tsx` — глобальная плашка.
- `frontend/src/locales/ru.json`, `frontend/src/locales/en.json`.

---

### Task 1: Protocol v3, model fields, store replica primitives

**Files:**
- Modify: `backend/federation/federation.go:52-56`
- Modify: `backend/model/group_calls.go`
- Modify: `backend/store/group_calls.go`
- Test: `backend/federation/federation_test.go`
- Test: `backend/store/group_calls_test.go`

- [ ] **Step 1: Write the failing tests**

Add to `backend/federation/federation_test.go`:

```go
func TestWellKnownAdvertisesProtocolV3(t *testing.T) {
	m := newTestManager(t, "local.test")
	pemStr, err := m.PublicKeyPEM()
	if err != nil {
		t.Fatal(err)
	}

	req := httptest.NewRequestWithContext(context.Background(), http.MethodGet, wellKnownPath, http.NoBody)
	rec := httptest.NewRecorder()
	m.WellKnownHandler(rec, req)

	var body struct {
		ServerDomain     string `json:"serverDomain"`
		PublicKeyPem     string `json:"publicKeyPem"`
		ProtocolVersions []int  `json:"protocolVersions"`
	}
	if err := json.NewDecoder(rec.Body).Decode(&body); err != nil {
		t.Fatal(err)
	}
	if body.ServerDomain != "local.test" || body.PublicKeyPem != pemStr {
		t.Fatalf("well-known = %+v", body)
	}
	if len(body.ProtocolVersions) != 1 || body.ProtocolVersions[0] != 3 {
		t.Fatalf("protocolVersions = %v, want [3]", body.ProtocolVersions)
	}
}
```

Add to `backend/store/group_calls_test.go`:

```go
func TestUpsertFederatedGroupCallReplacesActiveReplica(t *testing.T) {
	s := newTestStore(t)
	ctx := context.Background()
	started := time.Now().UTC().Add(-time.Minute)

	first := &model.GroupCall{
		ID: "call-1", ChatID: "chat-replica", Room: "chat:chat-replica",
		StartedBy: "alice:remote.test", StartedAt: started,
		Status: model.GroupCallStatusActive, OwnerServer: "remote.test",
		ParticipantIDs: []string{"alice:remote.test"},
	}
	if err := s.UpsertFederatedGroupCall(ctx, first); err != nil {
		t.Fatal(err)
	}

	second := &model.GroupCall{
		ID: "call-2", ChatID: "chat-replica", Room: "chat:chat-replica",
		StartedBy: "bob:remote.test", StartedAt: started.Add(time.Second),
		Status: model.GroupCallStatusActive, OwnerServer: "remote.test",
		ParticipantIDs: []string{"bob:remote.test"},
	}
	if err := s.UpsertFederatedGroupCall(ctx, second); err != nil {
		t.Fatal(err)
	}

	active, ok := s.GetActiveGroupCall(ctx, "chat-replica")
	if !ok || active.ID != "call-2" {
		t.Fatalf("active = %+v, want call-2", active)
	}
	old, ok := s.GetGroupCall(ctx, "call-1")
	if !ok || old.Status != model.GroupCallStatusEnded || old.EndReason != "replaced" {
		t.Fatalf("old = %+v", old)
	}
	if !slices.Equal(active.ParticipantIDs, []string{"bob:remote.test"}) {
		t.Fatalf("participant ids = %v", active.ParticipantIDs)
	}
}

func TestUpdateGroupCallParticipantsAndCardUpsert(t *testing.T) {
	s := newTestStore(t)
	ctx := context.Background()
	started := time.Now().UTC()

	call := &model.GroupCall{
		ID: "call-1", ChatID: "chat-1", Room: "chat:chat-1",
		StartedBy: testAlice, StartedAt: started,
		Status: model.GroupCallStatusActive, OwnerServer: "remote.test",
	}
	if err := s.UpsertFederatedGroupCall(ctx, call); err != nil {
		t.Fatal(err)
	}
	if err := s.UpdateGroupCallParticipants(ctx, "call-1", []string{testAlice, testBob}, 2); err != nil {
		t.Fatal(err)
	}

	stored, ok := s.GetGroupCall(ctx, "call-1")
	if !ok || !slices.Equal(stored.ParticipantIDs, []string{testAlice, testBob}) {
		t.Fatalf("stored = %+v", stored)
	}
	if stored.PeakParticipants != 2 {
		t.Fatalf("peak = %d, want 2", stored.PeakParticipants)
	}

	card := &model.Message{
		ID: "card-1", ChatID: "chat-1", FromID: testAlice, FromNick: "alice",
		Kind: model.MessageKindGroupCall, CallID: "call-1", CreatedAt: started,
	}
	inserted, err := s.UpsertGroupCallCard(ctx, card)
	if err != nil || !inserted {
		t.Fatalf("first insert = %v, %v", inserted, err)
	}
	inserted, err = s.UpsertGroupCallCard(ctx, card)
	if err != nil || inserted {
		t.Fatalf("second insert = %v, %v", inserted, err)
	}
}
```

Add `slices` to the store test imports.

- [ ] **Step 2: Run tests to verify they fail**

```bash
cd backend && go test ./federation/ ./store/ -run 'TestWellKnownHandler|TestUpsertFederatedGroupCall|TestUpdateGroupCallParticipants' -count=1
```

Expected: `protocolVersions = [2]` and `s.UpsertFederatedGroupCall undefined`.

- [ ] **Step 3: Implement the model**

In `backend/model/group_calls.go`:

```go
type GroupCall struct {
	ID               string     `gorm:"primaryKey"          json:"id"`
	ChatID           string     `gorm:"index;not null"      json:"chatId"`
	Room             string     `gorm:"not null"            json:"room"`
	StartedBy        string     `gorm:"not null"            json:"startedBy"`
	StartedAt        time.Time  `gorm:"not null"            json:"startedAt"`
	EndedAt          *time.Time `json:"endedAt,omitempty"`
	Status           string     `gorm:"not null;index"      json:"status"`
	PeakParticipants int        `gorm:"not null;default:0"  json:"peakParticipants"`
	EndReason        string     `gorm:"not null;default:''" json:"endReason,omitempty"`
	// OwnerServer is empty on the owner server and carries the owner domain
	// on a replica.
	OwnerServer string `gorm:"not null;default:''" json:"-"`
	// ParticipantIDs is the last SFU snapshot, persisted so catch-up and the
	// remote busy check do not need an SFU round trip.
	ParticipantIDs []string `gorm:"serializer:json" json:"-"`
}

type GroupCallView struct {
	ID               string     `json:"id"`
	ChatID           string     `json:"chatId"`
	Room             string     `json:"room"`
	StartedBy        string     `json:"startedBy"`
	Status           string     `json:"status"`
	StartedAt        time.Time  `json:"startedAt"`
	EndedAt          *time.Time `json:"endedAt,omitempty"`
	EndReason        string     `json:"endReason,omitempty"`
	ParticipantCount int        `json:"participantCount"`
	PeakParticipants int        `json:"peakParticipants"`
	RekeyBy          string     `json:"rekeyBy,omitempty"`
	ParticipantIDs   []string   `json:"participantIds,omitempty"`
}
```

- [ ] **Step 4: Implement the store methods**

In `backend/store/group_calls.go` add:

```go
// UpsertFederatedGroupCall stores a replica reported by the chat owner. A new
// active call ends the previous active replica of the same chat first.
func (s *Store) UpsertFederatedGroupCall(ctx context.Context, call *model.GroupCall) error {
	if call.ParticipantIDs == nil {
		call.ParticipantIDs = []string{}
	}

	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var active model.GroupCall
		err := tx.Where("chat_id = ? AND status = ? AND id <> ?",
			call.ChatID, model.GroupCallStatusActive, call.ID).First(&active).Error
		switch {
		case err == nil:
			// A delayed old started event must not replace a newer call.
			if call.Status == model.GroupCallStatusActive && active.StartedAt.After(call.StartedAt) {
				return nil
			}
			if err := tx.Model(&model.GroupCall{}).
				Where("id = ? AND status = ?", active.ID, model.GroupCallStatusActive).
				Updates(map[string]any{
					"status":     model.GroupCallStatusEnded,
					"ended_at":   time.Now().UTC(),
					"end_reason": "replaced",
				}).Error; err != nil {
				return err
			}
		case !errors.Is(err, gorm.ErrRecordNotFound):
			return err
		}

		return tx.Save(call).Error
	})
}

// UpdateGroupCallParticipants stores the SFU snapshot and raises the peak.
func (s *Store) UpdateGroupCallParticipants(ctx context.Context, callID string, ids []string, peak int) error {
	if ids == nil {
		ids = []string{}
	}
	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := tx.Model(&model.GroupCall{}).Where("id = ?", callID).
			Select("ParticipantIDs").
			Updates(&model.GroupCall{ParticipantIDs: ids}).Error; err != nil {
			return err
		}
		return tx.Model(&model.GroupCall{}).
			Where("id = ? AND peak_participants < ?", callID, peak).
			UpdateColumn("peak_participants", peak).Error
	})
}

// UpsertGroupCallCard inserts a card once and reports whether it was new.
func (s *Store) UpsertGroupCallCard(ctx context.Context, card *model.Message) (bool, error) {
	if card.UpdatedAt.IsZero() {
		card.UpdatedAt = card.CreatedAt
	}
	result := s.db.WithContext(ctx).Clauses(clause.OnConflict{DoNothing: true}).Create(card)
	return result.RowsAffected > 0, result.Error
}

// DeleteFederatedGroupCall removes a replica row and its keys.
func (s *Store) DeleteFederatedGroupCall(ctx context.Context, callID string) error {
	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var call model.GroupCall
		if err := tx.First(&call, "id = ? AND owner_server <> ''", callID).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return ErrGroupCallNotFound
			}
			return err
		}
		if err := tx.Where("call_id = ?", callID).Delete(&model.GroupCallKey{}).Error; err != nil {
			return err
		}
		return tx.Delete(&call).Error
	})
}
```

- [ ] **Step 5: Bump the protocol**

In `backend/federation/federation.go`:

```go
	// CurrentProtocolVersion is the version this server speaks. Version 3
	// adds federated group calls; a peer that does not speak it is refused
	// explicitly instead of receiving a route it cannot serve.
	CurrentProtocolVersion = 3
```

- [ ] **Step 6: Run the tests**

```bash
cd backend && go test ./federation/ ./store/ -run 'TestWellKnownHandler|TestUpsertFederatedGroupCall|TestUpdateGroupCallParticipants' -count=1
```

Expected: PASS.

- [ ] **Step 7: Commit (only with explicit user permission)**

```bash
git add backend/federation/federation.go backend/federation/federation_test.go \
  backend/model/group_calls.go backend/store/group_calls.go backend/store/group_calls_test.go
git commit -m "feat(federation): protocol v3 and group-call replica primitives"
```

---

### Task 2: ChatView.HostedRemotely and replica-aware group-call reads

**Files:**
- Modify: `backend/service/chat.go:94-112`, `:312-390`
- Modify: `backend/service/group_calls.go:100-112`, `:214-253`, `:510-530`
- Modify: `backend/service/sync.go`
- Test: `backend/service/chat_test.go`
- Test: `backend/service/group_calls_test.go`
- Test: `backend/service/sync_chats_test.go`

- [ ] **Step 1: Write the failing tests**

Add to `backend/service/chat_test.go`:

```go
func TestEnrichChatReportsHostedRemotely(t *testing.T) {
	s := newTestService(t)
	ctx := context.Background()

	local := &model.Chat{ID: "local", Type: chatTypeGroup, Members: []string{"alice:localhost:8080"}}
	if view := s.EnrichChat(ctx, local); view.HostedRemotely {
		t.Fatal("local chat must not be hosted remotely")
	}

	remote := &model.Chat{
		ID: "remote", Type: chatTypeGroup, Members: []string{"alice:localhost:8080"},
		RemoteServer: "remote.test",
	}
	if view := s.EnrichChat(ctx, remote); !view.HostedRemotely {
		t.Fatal("replica chat must be hosted remotely")
	}
}
```

Add to `backend/service/group_calls_test.go`:

```go
func TestReplicaCallUsesStoredParticipantsAndBusyCheck(t *testing.T) {
	ctx := context.Background()
	s, replica := newReplicaCallService(t, ctx)

	view := s.groupCallViewWithLive(ctx, replica)
	if view.ParticipantCount != 1 || !slices.Equal(view.ParticipantIDs, []string{"bob:remote.test"}) {
		t.Fatalf("view = %+v", view)
	}
	if !s.userInGroupCall(ctx, "bob:remote.test") {
		t.Fatal("replica participant must count as busy")
	}
	if s.userInGroupCall(ctx, "carol:remote.test") {
		t.Fatal("an SFU participant missing from the replica snapshot must not be busy")
	}
}

// newReplicaCallService builds a chat whose call is owned by remote.test. The
// local SFU knows two participants the replica snapshot does not list, so a
// test can tell whether a read went to the SFU or to the stored snapshot.
//
//nolint:revive // test helpers keep *testing.T first, matching the other fixtures.
func newReplicaCallService(t *testing.T, ctx context.Context) (*Service, *model.GroupCall) {
	t.Helper()

	s := newTestService(t)
	s.cfg.LiveKit = config.LiveKitConfig{
		Enabled: true, URL: "wss://livekit.example.com",
		APIKey: "k", APISecret: "0123456789abcdef0123456789abcdef",
	}
	s.SetLiveKitAdmin(&fakeLiveKitAdmin{rooms: map[string][]calls.LiveKitParticipant{
		"chat:chat-replica": {
			{Identity: "carol:remote.test"},
			{Identity: "dave:remote.test"},
		},
	}})

	chat := &model.Chat{
		ID: "chat-replica", Type: chatTypeGroup, Name: "team",
		Members: []string{
			"alice:localhost:8080", "bob:remote.test",
			"carol:remote.test", "dave:remote.test",
		},
		RemoteServer: "remote.test", CreatedAt: time.Now().UTC(),
	}
	if err := s.store.CreateRemoteChat(ctx, chat); err != nil {
		t.Fatal(err)
	}

	replica := &model.GroupCall{
		ID: "call-replica", ChatID: chat.ID, Room: "chat:" + chat.ID,
		StartedBy: "bob:remote.test", StartedAt: time.Now().UTC(),
		Status: model.GroupCallStatusActive, OwnerServer: "remote.test",
		ParticipantIDs: []string{"bob:remote.test"},
	}
	if err := s.store.UpsertFederatedGroupCall(ctx, replica); err != nil {
		t.Fatal(err)
	}

	return s, replica
}
```

- [ ] **Step 2: Run tests to verify they fail**

```bash
cd backend && go test ./service/ -run 'TestEnrichChatReportsHostedRemotely|TestReplicaCallUsesStoredParticipants' -count=1
```

Expected: compile error `view.HostedRemotely undefined`; the busy check returns false.

- [ ] **Step 3: Add the ChatView field**

In `backend/service/chat.go` add to `ChatView`:

```go
	// HostedRemotely marks a replica chat. The client uses it instead of
	// guessing from member domains.
	HostedRemotely bool `json:"hostedRemotely,omitempty"`
```

Set it in the `ChatView` literal inside `enrichChatFromNicks`:

```go
		HostedRemotely: chat.RemoteServer != "",
```

`SyncChatDTO` is converted directly from `ChatView`, so add the same field in
`backend/service/sync.go` and set it in `enrichSyncChat`; otherwise the package
does not compile and sync would omit the flag.

- [ ] **Step 4: Branch the group-call view and busy check**

In `backend/service/group_calls.go` add:

```go
// groupCallIsReplica reports whether the row is a cache of another server's
// call. Such a row must never touch the local SFU.
func (s *Service) groupCallIsReplica(call *model.GroupCall) bool {
	return call.OwnerServer != "" && call.OwnerServer != s.ServerDomain()
}
```

Update `groupCallView` to include the stored snapshot:

```go
func groupCallView(call *model.GroupCall) GroupCallView {
	ids := call.ParticipantIDs
	if ids == nil {
		ids = []string{}
	}
	return GroupCallView{
		ID:               call.ID,
		ChatID:           call.ChatID,
		Room:             call.Room,
		StartedBy:        call.StartedBy,
		Status:           call.Status,
		StartedAt:        call.StartedAt,
		EndedAt:          call.EndedAt,
		EndReason:        call.EndReason,
		ParticipantCount: len(ids),
		PeakParticipants: call.PeakParticipants,
		ParticipantIDs:   ids,
	}
}
```

At the top of `groupCallViewWithLive`:

```go
	view := groupCallView(call)
	if s.groupCallIsReplica(call) {
		return view
	}
```

In `attachGroupCallViews`, only query LiveKit for owned active calls:

```go
		if call.Status == model.GroupCallStatusActive && !s.groupCallIsReplica(call) {
			view = s.groupCallViewWithLive(ctx, call)
		}
```

In `userInGroupCall`, before the SFU branch:

```go
		if s.groupCallIsReplica(groupCall) {
			chat, ok := s.store.GetChat(ctx, groupCall.ChatID)
			if !ok || !IsMember(chat, userID) {
				continue
			}
			if slices.Contains(groupCall.ParticipantIDs, userID) {
				return true
			}
			continue
		}
```

- [ ] **Step 5: Run the tests**

```bash
cd backend && go test ./service/ -run 'TestEnrichChatReportsHostedRemotely|TestReplicaCallUsesStoredParticipants' -count=1
```

Expected: PASS.

- [ ] **Step 6: Commit (only with explicit user permission)**

```bash
git add backend/service/chat.go backend/service/chat_test.go \
  backend/service/group_calls.go backend/service/group_calls_test.go
git commit -m "feat(calls): read federated group-call replicas without the SFU"
```

---

### Task 3: Catch-up carries the active group call

**Files:**
- Modify: `backend/service/federation.go:703-745`, `:814-840`
- Modify: `backend/service/federation_catchup.go:161-220`, `:418-470`
- Add: `backend/service/group_calls_federated.go`
- Test: `backend/service/federation_catchup_test.go`
- Test: `backend/service/federation_test.go`

- [ ] **Step 1: Write the failing test**

Add to `backend/service/federation_catchup_test.go`:

```go
func TestCatchupAppliesActiveGroupCallReplica(t *testing.T) {
	s := newFedTestService(t)
	ctx := context.Background()
	started := time.Now().UTC().Add(-time.Minute)

	view := &GroupCallView{
		ID: "call-1", ChatID: "chat-1", Room: "chat:chat-1",
		StartedBy: "alice:remote.test", StartedAt: started,
		Status:         model.GroupCallStatusActive,
		ParticipantIDs: []string{"alice:remote.test"},
	}
	ok := s.ensureRemoteChat(ctx, "remote.test", &FederatedChatDTO{
		ID: "chat-1", Type: "group", Members: []string{"alice:localhost:8080", "bob:remote.test"},
		CreatedAt: started, ActiveGroupCall: view,
	})
	if !ok {
		t.Fatal("chat was not applied")
	}

	call, found := s.store.GetActiveGroupCall(ctx, "chat-1")
	if !found || call.ID != "call-1" || call.OwnerServer != "remote.test" {
		t.Fatalf("call = %+v, found = %v", call, found)
	}
	if !slices.Equal(call.ParticipantIDs, []string{"alice:remote.test"}) {
		t.Fatalf("participant ids = %v", call.ParticipantIDs)
	}

	// The next delta says the call is gone: the replica must end.
	if !s.ensureRemoteChat(ctx, "remote.test", &FederatedChatDTO{
		ID: "chat-1", Type: "group", Members: []string{"alice:localhost:8080", "bob:remote.test"},
		CreatedAt: started,
	}) {
		t.Fatal("chat update was not applied")
	}
	if _, found := s.store.GetActiveGroupCall(ctx, "chat-1"); found {
		t.Fatal("replica call is still active")
	}
}
```

Add `slices` and `model` imports to the test file.

Add a second test for the owner side of the DTO:

```go
func TestFederatedChatsIncludesActiveGroupCallOnlyForOwner(t *testing.T) {
	s := newFedTestService(t)
	ctx := context.Background()
	started := time.Now().UTC()

	alice, err := s.store.CreateUser(ctx, "alice@test.local", "alice", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	local, err := s.store.CreateGroupChat(ctx, "team", alice.ID, []string{"bob:remote.test"}, "")
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := s.store.CreateGroupCall(ctx, local.ID, alice.ID, "call-local", "card-local"); err != nil {
		t.Fatal(err)
	}
	replicaID := "chat-replica"
	if err := s.store.CreateRemoteChat(ctx, &model.Chat{
		ID: replicaID, Type: chatTypeGroup, Members: []string{"alice:localhost:8080", "bob:remote.test"},
		RemoteServer: "remote.test", CreatedAt: started,
	}); err != nil {
		t.Fatal(err)
	}
	if err := s.store.UpsertFederatedGroupCall(ctx, &model.GroupCall{
		ID: "call-replica", ChatID: replicaID, Room: "chat:" + replicaID,
		StartedBy: "bob:remote.test", StartedAt: started,
		Status: model.GroupCallStatusActive, OwnerServer: "remote.test",
	}); err != nil {
		t.Fatal(err)
	}

	chats := s.federatedChats(ctx, []string{local.ID, replicaID})
	if len(chats) != 2 {
		t.Fatalf("chats = %+v", chats)
	}
	for _, chat := range chats {
		if chat.ID == local.ID && chat.ActiveGroupCall == nil {
			t.Fatal("the owner chat is missing its active call")
		}
		if chat.ID == replicaID && chat.ActiveGroupCall != nil {
			t.Fatal("a replica must not leak its cached call")
		}
	}
}
```

Additional regression tests (all in `federation_catchup_test.go`, except the DTO
serialization test in `federation_test.go`):

- `TestApplyFederatedChatGroupCallIgnoresOtherOwner` — a chat owned by another peer stores nothing and sends no event.
- `TestApplyFederatedChatGroupCallSkipsUnchangedSnapshot` — an identical snapshot is neither written nor broadcast.
- `TestApplyFederatedChatGroupCallIgnoresParticipantOrder` — an order-only difference is not a change.
- `TestCatchupEndsReplicaCallOnce` — the missing call ends the replica with `replica_stale`, exactly one `group_call_ended` per member, and no repeat on the next catch-up.
- `TestCatchupAppliesChangedSnapshot` — a changed id/peak/participant snapshot is stored and broadcast.
- `TestCatchupAppliesParticipantChangeWithSamePeak` — participants changed, peak unchanged: still stored and broadcast.
- `TestCatchupAppliesPeakChangeWithSameParticipants` — peak changed, participants unchanged: still stored and broadcast.
- `TestCatchupSkipsPermanentReplicaErrors` — `ErrGroupCallIDConflict` and `ErrGroupCallInvalidReplica` are skips, not cursor-pinning failures.
- `TestCatchupReplacingCallBroadcastsEndedThenUpdated` — a new call id ends the old replica before the update is broadcast.
- `TestApplyFederatedChatGroupCallReportsTransientStoreError` — a transient store failure stays retryable.
- `TestApplyFederatedChatGroupCallRejectsInvalidView` — empty id, zero start, chat-id mismatch and a non-member starter are permanent skips.
- `TestApplyFederatedChatGroupCallUsesLocalChatIdentity` — the local chat id and `liveKitRoom(chat.ID)` win over the wire values.
- `TestCatchupDoesNotCallLocalSFU` — catch-up never queries `Participants`/`RoomExists` on the local SFU.
- `TestFederatedChatDTOMarshalsActiveGroupCall` — the JSON field is `activeGroupCall` and carries the view.
- `TestFederatedChatDTOOmitsNilActiveGroupCall` — a nil view is omitted from the JSON.
- `TestSyncFederatedPropagatesChatListError` — a chat-list store failure fails the whole sync instead of returning a DTO without the call.
- `TestChatAfterMemberSyncReloadsMembers` — the reload helper returns the updated membership.
- `TestAnnounceRemoteChatSendsCreated` — the post-create helper announces `chat_created` for every member.
- `TestCatchupKeepsExistingCallAfterStarterLeaves` — the same live call survives the starter's removal, a new call from a non-member does not.
- `TestCatchupDoesNotApplyCallWhenMembershipSyncFails` — a failed membership sync returns a retry before the call snapshot is validated.
- `TestCatchupReloadsMembersBeforeValidatingNewCall` — membership and a new call in one DTO are validated against the reloaded list.

- [ ] **Step 2: Run the test to verify it fails**

```bash
cd backend && go test ./service/ -run TestCatchupAppliesActiveGroupCallReplica -count=1
```

Expected: compile error `unknown field ActiveGroupCall`.

- [ ] **Step 3: Add the DTO field and fill it on the owner**

In `backend/service/federation.go`:

```go
type FederatedChatDTO struct {
	ID                string         `json:"id"`
	Type              string         `json:"type"`
	Name              string         `json:"name"`
	OwnerID           string         `json:"ownerId"`
	Members           []string       `json:"members"`
	BotID             string         `json:"botId,omitempty"`
	BotEncryptionMode string         `json:"botEncryptionMode,omitempty"`
	CreatedAt         time.Time      `json:"createdAt"`
	ActiveGroupCall   *GroupCallView `json:"activeGroupCall,omitempty"`
}
```

Change `federatedChats` to return an error and to query/fill the field only for
locally owned group chats. `SyncFederated` must propagate that error instead of
returning a DTO without `activeGroupCall`, otherwise peers end live calls:

```go
	chats, err := s.federatedChats(ctx, fedChatIDs)
	if err != nil {
		return SyncFederatedResponse{}, err
	}

	return SyncFederatedResponse{
		// ...
		Chats: chats,
		// ...
	}, nil
```

```go
func (s *Service) federatedChats(ctx context.Context, chatIDs []string) ([]FederatedChatDTO, error) {
	if len(chatIDs) == 0 {
		return []FederatedChatDTO{}, nil
	}

	chats, err := s.store.GetChatsByIDs(ctx, chatIDs)
	if err != nil {
		return nil, err
	}

	out := make([]FederatedChatDTO, 0, len(chats))

	// Only owned group chats advertise a call, and only they need the call
	// query: a replica's cached row is the owner's state seen through
	// catch-up, and echoing it back would let a stale cache overwrite the
	// owner's live call.
	ownedIDs := make([]string, 0, len(chats))
	for idx := range chats {
		if chats[idx].RemoteServer == "" && chats[idx].Type == chatTypeGroup {
			ownedIDs = append(ownedIDs, chats[idx].ID)
		}
	}

	var activeCalls map[string]*model.GroupCall
	if len(ownedIDs) > 0 {
		activeCalls, err = s.store.ActiveGroupCallsByChats(ctx, ownedIDs)
		if err != nil {
			return nil, err
		}
	}

	for idx := range chats {
		dto := FederatedChatDTO{
			ID:                chats[idx].ID,
			Type:              chats[idx].Type,
			Name:              chats[idx].Name,
			OwnerID:           chats[idx].OwnerID,
			Members:           chats[idx].Members,
			BotID:             chats[idx].BotID,
			BotEncryptionMode: chats[idx].BotEncryptionMode,
			CreatedAt:         chats[idx].CreatedAt,
		}
		if chats[idx].RemoteServer == "" && chats[idx].Type == chatTypeGroup {
			if call, ok := activeCalls[chats[idx].ID]; ok {
				view := groupCallView(call)
				dto.ActiveGroupCall = &view
			}
		}
		out = append(out, dto)
	}

	return out, nil
}
```

- [ ] **Step 4: Add the replica apply helper**

Create `backend/service/group_calls_federated.go` with the first helper:

```go
package service

import (
	"context"
	"errors"
	"slices"
	"time"

	"fast_chat/model"
	"fast_chat/store"
)

// applyFederatedChatGroupCall reconciles a replica with the owner's state from
// a catch-up DTO. A chat owned by another peer is skipped: only the owner is
// authoritative for its call. The bool reports whether the delta row was
// applied; false keeps the catch-up cursor before this page for a retry.
func (s *Service) applyFederatedChatGroupCall(ctx context.Context, peer string, chat *model.Chat, view *GroupCallView) bool {
	if chat.RemoteServer != peer {
		return true
	}
	if chat.Type != chatTypeGroup {
		return true
	}

	if view == nil || view.Status != model.GroupCallStatusActive {
		active, ok := s.store.GetActiveGroupCall(ctx, chat.ID)
		if !ok {
			return true
		}
		ended, ok := s.store.EndGroupCall(ctx, active.ID, "replica_stale", time.Now().UTC())
		if !ok {
			log().Warn("federated replica call could not be ended",
				"chatID", chat.ID, "callID", active.ID)
			return true
		}
		s.broadcastGroupCall(ctx, chat.ID, eventGroupCallEnded, groupCallView(ended))
		return true
	}

	existing, hasActive := s.store.GetActiveGroupCall(ctx, chat.ID)
	if !validFederatedGroupCallView(chat, view, existing) {
		log().Warn("federated group call replica rejected",
			"chatID", chat.ID, "callID", view.ID, "startedBy", view.StartedBy)
		return true
	}

	if hasActive && replicaSnapshotUnchanged(existing, view) {
		return true
	}

	call := &model.GroupCall{
		ID: view.ID, ChatID: chat.ID, Room: liveKitRoom(chat.ID),
		StartedBy: view.StartedBy, StartedAt: view.StartedAt,
		EndedAt: view.EndedAt, Status: view.Status,
		PeakParticipants: view.PeakParticipants, EndReason: view.EndReason,
		OwnerServer: peer, ParticipantIDs: view.ParticipantIDs,
	}
	if err := s.store.UpsertFederatedGroupCall(ctx, call); err != nil {
		if errors.Is(err, store.ErrGroupCallStale) {
			return true
		}
		if isPermanentReplicaStoreError(err) {
			// A row that can never be stored must not pin the peer's whole
			// delta: skipping it lets the cursor advance past the bad row.
			log().Warn("federated group call replica rejected",
				"chatID", chat.ID, "callID", call.ID, "err", err)
			return true
		}
		log().Warn("federated group call replica could not be stored", "chatID", chat.ID, "err", err)
		return false
	}

	// The owner replaced the call: members have to see the old call end
	// before the new one starts.
	if hasActive && existing.ID != view.ID {
		if old, ok := s.store.GetGroupCall(ctx, existing.ID); ok {
			s.broadcastGroupCall(ctx, chat.ID, eventGroupCallEnded, groupCallView(old))
		} else {
			log().Warn("ended federated replica call could not be loaded",
				"chatID", chat.ID, "callID", existing.ID)
		}
	}
	s.broadcastGroupCall(ctx, chat.ID, eventGroupCallUpdated, groupCallView(call))
	return true
}

// validFederatedGroupCallView rejects a wire snapshot the owner could not have
// produced for this chat. The id and starter are invariants the local row and
// the SSE consumers rely on. Protocol v3 always sends the chat id; an omitted
// one is accepted only as malformed-producer robustness, because the local id
// is authoritative.
//
// A starter that left the chat is accepted only for the same live call: being
// removed from the membership must not freeze the replica's snapshot.
func validFederatedGroupCallView(chat *model.Chat, view *GroupCallView, existing *model.GroupCall) bool {
	if view.ID == "" || view.StartedAt.IsZero() || view.StartedBy == "" {
		return false
	}
	if !IsMember(chat, view.StartedBy) &&
		(existing == nil || existing.ID != view.ID || existing.StartedBy != view.StartedBy) {

		return false
	}
	return view.ChatID == "" || view.ChatID == chat.ID
}

func replicaSnapshotUnchanged(existing *model.GroupCall, view *GroupCallView) bool {
	return existing.ID == view.ID &&
		existing.PeakParticipants == view.PeakParticipants &&
		sameParticipantSnapshot(existing.ParticipantIDs, view.ParticipantIDs)
}

// isPermanentReplicaStoreError reports replica rows that can never be stored.
// ErrGroupCallInvalidReplica is unreachable through catch-up because
// validFederatedGroupCallView rejects such snapshots first; the branch stays as
// a defensive guard for other callers of the store method.
func isPermanentReplicaStoreError(err error) bool {
	return errors.Is(err, store.ErrGroupCallIDConflict) ||
		errors.Is(err, store.ErrGroupCallInvalidReplica)
}

// sameParticipantSnapshot compares participant multisets: the SFU does not
// promise a stable order, but duplicates are significant.
func sameParticipantSnapshot(first, second []string) bool {
	if slices.Equal(first, second) {
		return true
	}

	sortedFirst := slices.Clone(first)
	sortedSecond := slices.Clone(second)
	slices.Sort(sortedFirst)
	slices.Sort(sortedSecond)

	return slices.Equal(sortedFirst, sortedSecond)
}
```

Call it in `ensureRemoteChat` through `updateRemoteChat` for an existing
replica. A failed membership sync returns before the call is validated, and the
chat is reloaded only when the member set actually changed:

```go
func (s *Service) updateRemoteChat(ctx context.Context, peer string, existing *model.Chat, chat *FederatedChatDTO, mode string) bool {
	if existing.RemoteServer != peer {
		return true
	}

	applied := true
	// ... bot metadata handling ...

	membersChanged := len(chat.Members) > 0 && !sameMemberSet(existing.Members, chat.Members)
	if !s.syncRemoteChatMembers(ctx, peer, existing, chat) {
		return false
	}
	if membersChanged {
		existing = s.chatAfterMemberSync(ctx, existing)
	}
	if !s.applyFederatedChatGroupCall(ctx, peer, existing, chat.ActiveGroupCall) {
		applied = false
	}

	return applied
}
```

And for a newly created replica after `CreateRemoteChat`, the chat is always
created and announced; only the `applied` result is retried:

```go
	// Known limitation: on the create path there is no previous active call to
	// match, so a snapshot whose starter already left the chat is permanently
	// skipped. Adopting it would need a test-only seam to fake the prior call.
	applied := s.applyFederatedChatGroupCall(ctx, peer, remote, chat.ActiveGroupCall)
	s.announceRemoteChat(ctx, remote)

	return applied
```

`announceRemoteChat` keeps the post-create notification out of the failure
path: it restores the bot lookup and sends `chat_created` for every member,
even when the call replica could not be applied.

```go
func (s *Service) announceRemoteChat(ctx context.Context, chat *model.Chat) {
	s.ensureBotChatReplica(ctx, chat)

	enriched := s.EnrichChat(ctx, chat)
	for _, memberID := range chat.Members {
		s.sendEvent(memberID, sse.Event{Event: eventChatCreated, Data: enriched})
	}
}
```

Also add the batching note in `applyFederatedDelta`:

```go
	// Perf note: applyFederatedChatGroupCall looks up each replica's active
	// call one by one; batch those lookups into ActiveGroupCallsByChats here
	// if the chat loop ever becomes hot.
```

- [ ] **Step 5: Run the test**

```bash
cd backend && go test ./service/ -run 'TestCatchup|TestFederatedChats|TestApplyFederatedChatGroupCall|TestFederatedChatDTO' -count=1
```

Expected: PASS.

- [ ] **Step 6: Commit (only with explicit user permission)**

```bash
git add backend/service/federation.go backend/service/federation_catchup.go \
  backend/service/federation_catchup_test.go backend/service/group_calls_federated.go
git commit -m "feat(federation): reconcile group calls through catch-up"
```

---

### Task 4: Common join, remote join proxy, display name and avatars

**Files:**
- Modify: `backend/service/group_calls.go:124-208`, `:255-266`
- Modify: `backend/store/group_calls.go:29-115`
- Modify: `backend/service/group_calls_federated.go`
- Modify: `backend/transport/errors.go:432-440`
- Test: `backend/service/group_calls_test.go`
- Test: `backend/service/group_calls_federated_test.go`
- Test: `backend/transport/errors_test.go`

- [ ] **Step 1: Write the failing tests**

Add to `backend/service/group_calls_test.go`:

```go
func TestJoinGroupCallAllowsRemoteMembersAndHidesAvatar(t *testing.T) {
	s := newTestService(t)
	s.cfg.LiveKit = config.LiveKitConfig{
		Enabled: true, URL: "wss://livekit.example.com",
		APIKey: "k", APISecret: "0123456789abcdef0123456789abcdef",
	}
	ctx := context.Background()
	alice, err := s.store.CreateUser(ctx, "alice@test.local", "alice", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	if err := s.store.DB().Model(&model.User{}).Where("id = ?", alice.ID).
		Update("avatar_file_id", "avatar-1").Error; err != nil {
		t.Fatal(err)
	}
	chat, err := s.store.CreateGroupChat(ctx, "team", alice.ID, []string{"bob:remote.test"}, "")
	if err != nil {
		t.Fatal(err)
	}
	s.SetLiveKitAdmin(&fakeLiveKitAdmin{rooms: map[string][]calls.LiveKitParticipant{}})

	join, err := s.JoinGroupCall(ctx, alice.ID, chat.ID)
	if err != nil {
		t.Fatal(err)
	}
	_, grants, err := verifyGroupCallToken(t, join.Token, s.cfg.LiveKit.APISecret)
	if err != nil {
		t.Fatal(err)
	}
	var metadata groupCallTokenMetadata
	if err := json.Unmarshal([]byte(grants.Metadata), &metadata); err != nil {
		t.Fatal(err)
	}
	if metadata.AvatarURL != "" {
		t.Fatalf("avatar = %q, want empty for a federated group", metadata.AvatarURL)
	}
}
```

Replace the subtest `remote member` in `TestJoinGroupCallRejectsRemoteMemberAndBot` with a positive assertion (or delete it; the new test above covers it). Keep the bot subtest but expect:

```go
		if _, err := s.JoinGroupCall(ctx, alice.ID, chat.ID); !errors.Is(err, ErrGroupCallBotMember) {
			t.Fatalf("error = %v, want ErrGroupCallBotMember", err)
		}
```

Add `backend/service/group_calls_federated_test.go`:

```go
package service

import (
	"context"
	"encoding/json"
	"net/http"
	"testing"
	"time"

	"fast_chat/calls"
	"fast_chat/config"
	"fast_chat/model"
)

func newFedGroupCallService(t *testing.T) (*Service, *fakeLiveKitAdmin, *fakeFed, string) {
	t.Helper()
	s := newTestService(t)
	s.cfg.LiveKit = config.LiveKitConfig{
		Enabled: true, URL: "wss://livekit.example.com",
		APIKey: "k", APISecret: "0123456789abcdef0123456789abcdef",
	}
	admin := &fakeLiveKitAdmin{rooms: map[string][]calls.LiveKitParticipant{}}
	s.SetLiveKitAdmin(admin)
	fed := &fakeFed{}
	s.SetFederationClient(fed)

	ctx := context.Background()
	if _, err := s.store.CreateUser(ctx, "bob@test.local", "bob", "localhost:8080", time.Hour); err != nil {
		t.Fatal(err)
	}
	chat := &model.Chat{
		ID: "chat-replica", Type: chatTypeGroup, Name: "team",
		Members: []string{"alice:remote.test", "bob:localhost:8080"},
		RemoteServer: "remote.test", CreatedAt: time.Now().UTC(),
	}
	if err := s.store.CreateRemoteChat(ctx, chat); err != nil {
		t.Fatal(err)
	}
	return s, admin, fed, chat.ID
}

func TestJoinFederatedGroupCallCreatesOwnerCall(t *testing.T) {
	s := newTestService(t)
	s.cfg.LiveKit = config.LiveKitConfig{
		Enabled: true, URL: "wss://livekit.example.com",
		APIKey: "k", APISecret: "0123456789abcdef0123456789abcdef",
	}
	s.SetLiveKitAdmin(&fakeLiveKitAdmin{rooms: map[string][]calls.LiveKitParticipant{}})

	ctx := context.Background()
	alice, err := s.store.CreateUser(ctx, "alice@test.local", "alice", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	chat, err := s.store.CreateGroupChat(ctx, "team", alice.ID, []string{"bob:remote.test"}, "")
	if err != nil {
		t.Fatal(err)
	}

	join, err := s.JoinFederatedGroupCall(ctx, "remote.test", "bob:remote.test", chat.ID, "Bob")
	if err != nil {
		t.Fatal(err)
	}
	if join.Token == "" || join.Call.ID == "" || join.Call.Status != model.GroupCallStatusActive {
		t.Fatalf("join = %+v", join)
	}
	if join.Call.StartedBy != "bob:remote.test" {
		t.Fatalf("startedBy = %q", join.Call.StartedBy)
	}

	messages, _, _, err := s.store.GetMessagesPaginatedE(ctx, chat.ID, 10, "")
	if err != nil {
		t.Fatal(err)
	}
	var found bool
	for _, msg := range messages {
		if msg.Kind == model.MessageKindGroupCall && msg.FromNick == "Bob" {
			found = true
		}
	}
	if !found {
		t.Fatal("the federated starter nick is missing from the card")
	}
}

func TestJoinGroupCallProxiesReplicaToOwner(t *testing.T) {
	s, _, fed, chatID := newFedGroupCallService(t)
	fed.responseBody, _ = json.Marshal(GroupCallJoin{
		Call: GroupCallView{
			ID: "call-1", ChatID: chatID, Room: "chat:" + chatID,
			StartedBy: "bob:localhost:8080", StartedAt: time.Now().UTC(),
			Status: model.GroupCallStatusActive, ParticipantIDs: []string{"bob:localhost:8080"},
		},
		Token: "jwt", LiveKitURL: "wss://livekit.remote.test",
	})

	join, err := s.JoinGroupCall(context.Background(), "bob:localhost:8080", chatID)
	if err != nil {
		t.Fatal(err)
	}
	if join.Token != "jwt" {
		t.Fatalf("token = %q", join.Token)
	}
	method, urlStr, body := fed.lastRequest()
	if method != http.MethodPost || urlStr != "https://remote.test/api/federated/groups/"+chatID+"/call/join" {
		t.Fatalf("request = %s %s", method, urlStr)
	}
	payload := body.(map[string]any)
	if payload["userId"] != "bob:localhost:8080" || payload["displayName"] != "bob" {
		t.Fatalf("body = %+v", payload)
	}
	if _, ok := s.store.GetActiveGroupCall(context.Background(), chatID); !ok {
		t.Fatal("the join response was not cached as a replica")
	}
}
```

- [ ] **Step 2: Run the tests to verify they fail**

```bash
cd backend && go test ./service/ -run 'TestJoinGroupCallAllowsRemoteMembers|TestJoinFederatedGroupCall|TestJoinGroupCallProxiesReplica' -count=1
```

Expected: `JoinFederatedGroupCall undefined`; the old remote-member rejection still fails the new positive test until the local-only check is removed.

- [ ] **Step 3: Add `CreateGroupCallWithCreated`**

Keep `CreateGroupCall` as a thin wrapper and add the shared implementation:

```go
func (s *Store) CreateGroupCall(ctx context.Context, chatID, starterID, callID, cardMessageID string) (*model.GroupCall, *model.Message, error) {
	call, card, _, err := s.CreateGroupCallWithCreated(ctx, chatID, starterID, "", callID, cardMessageID)
	return call, card, err
}

func (s *Store) CreateGroupCallWithCreated(
	ctx context.Context, chatID, starterID, starterNick, callID, cardMessageID string,
) (*model.GroupCall, *model.Message, bool, error) {
	// ... existing transaction ...
}
```

`created` is true only when this transaction inserted the call row, so only the
winner of a concurrent join announces it. `starterNick` is passed to
`ensureGroupCallCard`, but only when `starterID == call.StartedBy`: a different
joiner must not author the starter's recreated card.

Add `MergeGroupCallParticipants` next to `UpdateGroupCallParticipants`: it
unions the stored snapshot with the incoming ids (deduped) and raises the peak.
Use it from the join path. Keep `UpdateGroupCallParticipants` exact for webhook
use.

- [ ] **Step 4: Refactor the service join**

Replace `JoinGroupCall` and move the existing join body into `joinGroupCall`:

```go
func (s *Service) JoinGroupCall(ctx context.Context, userID, chatID string) (GroupCallJoin, error) {
	chat, err := s.Chat(ctx, chatID)
	if err != nil {
		return GroupCallJoin{}, err
	}
	if chat.Type != chatTypeGroup {
		return GroupCallJoin{}, ErrGroupCallNotGroup
	}
	if !IsMember(chat, userID) {
		return GroupCallJoin{}, ErrNotParticipant
	}
	if chat.RemoteServer != "" && chat.RemoteServer != s.ServerDomain() {
		if err := s.checkGroupCallCallerBusy(ctx, userID, chat.ID); err != nil {
			return GroupCallJoin{}, err
		}
		return s.joinFederatedGroupCall(ctx, userID, chat)
	}

	displayName, avatarURL := s.groupCallIdentity(ctx, userID)
	if s.chatHasRemoteMembers(chat) {
		avatarURL = ""
	}
	return s.joinGroupCall(ctx, chat, userID, displayName, avatarURL)
}

func (s *Service) joinGroupCall(ctx context.Context, chat *model.Chat, userID, displayName, avatarURL string) (GroupCallJoin, error) {
	if chat.Type != chatTypeGroup {
		return GroupCallJoin{}, ErrGroupCallNotGroup
	}
	if !IsMember(chat, userID) {
		return GroupCallJoin{}, ErrNotParticipant
	}
	if err := s.ensureGroupCallable(ctx, chat); err != nil {
		return GroupCallJoin{}, err
	}
	if err := s.checkGroupCallCallerBusy(ctx, userID, chat.ID); err != nil {
		return GroupCallJoin{}, err
	}
	if s.livekit == nil || s.cfg == nil || !s.cfg.LiveKit.Enabled {
		return GroupCallJoin{}, ErrGroupCallUnavailable
	}

	room := liveKitRoom(chat.ID)

	adminCtx, cancel := context.WithTimeout(ctx, groupCallAdminTimeout)
	participants, err := s.groupCallLiveParticipants(adminCtx, chat, room)
	cancel()
	if err != nil {
		return GroupCallJoin{}, fmt.Errorf("%w: %w", ErrGroupCallSFUUnavailable, err)
	}

	alreadyConnected := slices.ContainsFunc(participants, func(p calls.LiveKitParticipant) bool {
		return p.Identity == userID
	})
	if limit := s.groupCallCap(); !alreadyConnected && len(participants) >= limit {
		return GroupCallJoin{}, ErrGroupCallFull
	}

	call, card, created, err := s.store.CreateGroupCallWithCreated(ctx, chat.ID, userID, displayName, newGroupCallID(), newGroupCallCardID())
	if err != nil {
		return GroupCallJoin{}, err
	}
	if call.Status != model.GroupCallStatusActive {
		return GroupCallJoin{}, ErrGroupCallEnded
	}

	token, err := newGroupCallToken(s.cfg.LiveKit, userID, room, displayName, avatarURL)
	if err != nil {
		return GroupCallJoin{}, err
	}

	ids := groupCallParticipantIDs(participants, userID, alreadyConnected)
	view := groupCallView(call)
	view.ParticipantIDs = ids
	view.ParticipantCount = len(ids)
	if view.ParticipantCount > view.PeakParticipants {
		view.PeakParticipants = view.ParticipantCount
	}
	view.RekeyBy = groupCallRekeyBy(participants, call.StartedBy)
	if err := s.store.MergeGroupCallParticipants(ctx, call.ID, ids, view.PeakParticipants); err != nil {
		log().Warn("failed to merge group call participants", "call", call.ID, "err", err)
	}

	if created {
		s.notifyGroupCallStarted(ctx, chat, call, card, &view)
	}

	return GroupCallJoin{Call: view, Token: token, LiveKitURL: s.cfg.LiveKit.URL}, nil
}

func (s *Service) checkGroupCallCallerBusy(ctx context.Context, userID, chatID string) error {
	if s.calls != nil {
		if current, ok := s.CurrentCall(ctx, userID); ok && current.State != calls.StateEnded {
			return calls.ErrBusyCaller
		}
	}
	// The current chat is excluded: rejoining it refreshes the token. Any
	// other live call blocks the caller.
	if s.userInGroupCallExcept(ctx, userID, chatID) {
		return calls.ErrBusyCaller
	}
	return nil
}

func (s *Service) chatHasRemoteMembers(chat *model.Chat) bool {
	for _, memberID := range chat.Members {
		domain := s.remoteServerFromID(memberID)
		if domain != "" && domain != s.ServerDomain() {
			return true
		}
	}
	return false
}

func groupCallParticipantIDs(participants []calls.LiveKitParticipant, userID string, connected bool) []string {
	ids := make([]string, 0, len(participants)+1)
	for _, participant := range participants {
		ids = append(ids, participant.Identity)
	}
	if !connected {
		ids = append(ids, userID)
	}
	return ids
}

// ensureGroupCallable rejects bots; federated members are allowed.
func (s *Service) ensureGroupCallable(ctx context.Context, chat *model.Chat) error {
	for _, memberID := range chat.Members {
		if profile, ok := s.store.GetUserByID(ctx, memberID); ok && profile.IsBot {
			return ErrGroupCallBotMember
		}
	}
	return nil
}
```

Replace `ErrGroupCallNotLocal` with:

```go
	// ErrGroupCallBotMember rejects a group call in a chat with a bot: a bot
	// has no media session and no key path.
	ErrGroupCallBotMember = errors.New("group calls are not available in chats with bots")
	// ErrGroupCallNotFederated means the owner cannot serve federated calls.
	ErrGroupCallNotFederated = errors.New("the chat owner does not support federated group calls")
```

Remove `ensureLocalGroupCall`.

Update the existing mapping in `backend/transport/errors.go` so the renamed
sentinel compiles and the client receives the new code:

```go
	{
		sentinel: service.ErrGroupCallBotMember,
		target: &statusError{
			ErrorMessage: service.ErrGroupCallBotMember.Error(),
			ErrorCode:    "group-call-has-bot",
			code:         http.StatusForbidden,
		},
	},
```

Update the corresponding row in `backend/transport/errors_test.go`:

```go
		{service.ErrGroupCallBotMember, "group-call-has-bot", http.StatusForbidden},
```

Also add the machine-readable code to the existing `service.ErrNotParticipant`
mapping, so a federated `not-participant` answer round-trips:

```go
	{
		sentinel: service.ErrNotParticipant,
		target: &statusError{
			ErrorMessage: "not a participant of the call",
			ErrorCode:    "not-participant",
			code:         http.StatusForbidden,
		},
	},
```

```go
		{service.ErrNotParticipant, "not-participant", http.StatusForbidden},
```

- [ ] **Step 5: Add the federated join and display-name handling**

Append to `backend/service/group_calls_federated.go`:

```go
func (s *Service) JoinFederatedGroupCall(ctx context.Context, peer, userID, chatID, displayName string) (GroupCallJoin, error) {
	chat, err := s.Chat(ctx, chatID)
	if err != nil {
		return GroupCallJoin{}, err
	}
	if chat.RemoteServer != "" {
		return GroupCallJoin{}, ErrGroupCallNotGroup
	}
	if !UserIDBelongsToServer(userID, peer) {
		return GroupCallJoin{}, ErrNotParticipant
	}
	name, err := normalizeDisplayName(displayName)
	if err != nil {
		name = userID
	}
	return s.joinGroupCall(ctx, chat, userID, name, "")
}

func (s *Service) joinFederatedGroupCall(ctx context.Context, userID string, chat *model.Chat) (GroupCallJoin, error) {
	if s.fed == nil {
		return GroupCallJoin{}, ErrGroupCallNotFederated
	}
	body := map[string]any{
		keyUserID:     userID,
		"displayName": s.nickOf(ctx, userID),
	}
	path := "/api/federated/groups/" + url.PathEscape(chat.ID) + "/call/join"
	data, err := s.fed.Request(ctx, http.MethodPost, s.fed.URL(chat.RemoteServer, path), body)
	if err != nil {
		return GroupCallJoin{}, mapFederatedGroupCallError(err)
	}

	var join GroupCallJoin
	if err := json.Unmarshal(data, &join); err != nil {
		return GroupCallJoin{}, ErrGroupCallUnavailable
	}
	normalized, ok := s.normalizeFederatedGroupCallView(ctx, chat, &join.Call)
	if !ok {
		return GroupCallJoin{}, ErrGroupCallUnavailable
	}
	join.Call = normalized
	s.cacheFederatedGroupCall(ctx, chat, &join.Call)
	return join, nil
}

// normalizeFederatedGroupCallView requires an active view for this chat with a
// member starter, then rewrites the local chat id and room.
func (s *Service) normalizeFederatedGroupCallView(ctx context.Context, chat *model.Chat, view *GroupCallView) (GroupCallView, bool) {
	if view == nil || view.Status != model.GroupCallStatusActive {
		return GroupCallView{}, false
	}
	existing, _ := s.store.GetActiveGroupCall(ctx, chat.ID)
	if !validFederatedGroupCallView(chat, view, existing) {
		return GroupCallView{}, false
	}
	normalized := *view
	normalized.ChatID = chat.ID
	normalized.Room = liveKitRoom(chat.ID)
	return normalized, true
}

func (s *Service) cacheFederatedGroupCall(ctx context.Context, chat *model.Chat, view *GroupCallView) bool {
	call := &model.GroupCall{
		ID: view.ID, ChatID: chat.ID, Room: view.Room,
		StartedBy: view.StartedBy, StartedAt: view.StartedAt,
		EndedAt: view.EndedAt, Status: view.Status,
		PeakParticipants: view.PeakParticipants, EndReason: view.EndReason,
		OwnerServer: chat.RemoteServer, ParticipantIDs: view.ParticipantIDs,
	}
	if err := s.store.UpsertFederatedGroupCall(ctx, call); err != nil {
		if !errors.Is(err, store.ErrGroupCallStale) {
			log().Warn("federated group call replica could not be cached", "chatID", chat.ID, "err", err)
		}
		return false
	}
	return true
}

func mapFederatedGroupCallError(err error) error {
	var statusErr *federation.StatusError
	if errors.As(err, &statusErr) {
		var body struct {
			Code string `json:"code"`
		}
		if json.Unmarshal([]byte(statusErr.Body), &body) == nil {
			switch body.Code {
			case "group-call-full":
				return ErrGroupCallFull
			case "group-call-ended":
				return ErrGroupCallEnded
			case "group-call-not-group":
				return ErrGroupCallNotGroup
			case "group-call-unavailable":
				return ErrGroupCallUnavailable
			case "group-call-has-bot":
				return ErrGroupCallBotMember
			case "group-call-not-federated":
				return ErrGroupCallNotFederated
			case "busy-caller":
				return calls.ErrBusyCaller
			case "not-participant":
				return ErrNotParticipant
			}
		}
	}
	if errors.Is(err, federation.ErrNoCommonProtocol) {
		return ErrGroupCallNotFederated
	}
	return ErrGroupCallUnavailable
}
```

Update imports in the file for `context`, `encoding/json`, `errors`, `net/http`, `net/url`, `fast_chat/calls`, `fast_chat/federation`, `fast_chat/model`, `fast_chat/store`.

- [ ] **Step 6: Add lazy replica read**

In `GroupCallForChat` after the local lookup returns no call, add for replicas:

```go
	if chat.Type == chatTypeGroup && chat.RemoteServer != "" && chat.RemoteServer != s.ServerDomain() {
		view, found, err := s.federatedGroupCallForChat(ctx, userID, chat)
		if err != nil {
			log().Warn("federated group call read failed", "chatID", chat.ID, "err", err)
			return nil, false, nil
		}
		if found {
			return &view, true, nil
		}
	}
```

Add to `group_calls_federated.go`:

```go
// federatedGroupCallForChat reads the active call of a remote chat lazily. A
// replica may not have caught up yet, and the card must render on first open.
//
// TODO: there is no negative cache for "the owner has no active call" yet.
// Rely on the 30-second federated catch-up and revisit if polling becomes a
// problem.
func (s *Service) federatedGroupCallForChat(ctx context.Context, userID string, chat *model.Chat) (GroupCallView, bool, error) {
	if s.fed == nil {
		return GroupCallView{}, false, ErrGroupCallNotFederated
	}
	path := "/api/federated/groups/" + url.PathEscape(chat.ID) + "/call?userId=" + url.QueryEscape(userID)
	data, err := s.fed.Request(ctx, http.MethodGet, s.fed.URL(chat.RemoteServer, path), nil)
	if err != nil {
		return GroupCallView{}, false, mapFederatedGroupCallError(err)
	}
	var body struct {
		Call *GroupCallView `json:"call"`
	}
	if err := json.Unmarshal(data, &body); err != nil {
		return GroupCallView{}, false, ErrGroupCallUnavailable
	}
	if body.Call == nil || body.Call.Status != model.GroupCallStatusActive {
		return GroupCallView{}, false, nil
	}
	normalized, ok := s.normalizeFederatedGroupCallView(ctx, chat, body.Call)
	if !ok {
		return GroupCallView{}, false, ErrGroupCallUnavailable
	}
	_, hadActive := s.store.GetActiveGroupCall(ctx, chat.ID)
	if s.cacheFederatedGroupCall(ctx, chat, &normalized) && !hadActive {
		s.broadcastGroupCall(ctx, chat.ID, eventGroupCallUpdated, normalized)
	}
	return normalized, true, nil
}
```

- [ ] **Step 7: Run the tests**

```bash
cd backend && go test ./service/ -run 'TestJoinGroupCallAllowsRemoteMembers|TestJoinFederatedGroupCall|TestJoinGroupCallProxiesReplica|TestJoinGroupCallRejects' -count=1
```

Expected: PASS.

- [ ] **Step 8: Commit (only with explicit user permission)**

```bash
git add backend/store/group_calls.go backend/service/group_calls.go \
  backend/service/group_calls_federated.go backend/service/group_calls_test.go \
  backend/service/group_calls_federated_test.go backend/transport/errors.go \
  backend/transport/errors_test.go
git commit -m "feat(calls): join federated group calls through the owner server"
```

---

### Task 5: Federated events, push, key fan-out and key proxy

**Files:**
- Modify: `backend/service/group_calls.go:380-448`, `:471-530`
- Modify: `backend/service/group_calls_webhook.go:26-28`, `:61-187`
- Modify: `backend/service/group_calls_federated.go`
- Modify: `backend/service/chat.go:905-915` (RemoveChatMember replica guard)
- Test: `backend/service/group_calls_federated_test.go`
- Test: `backend/service/group_calls_test.go`

- [ ] **Step 1: Write the failing tests**

Append to `backend/service/group_calls_federated_test.go`:

```go
func TestOwnerJoinFederatesStartedEvent(t *testing.T) {
	s := newTestService(t)
	s.cfg.LiveKit = config.LiveKitConfig{
		Enabled: true, URL: "wss://livekit.example.com",
		APIKey: "k", APISecret: "0123456789abcdef0123456789abcdef",
	}
	s.SetLiveKitAdmin(&fakeLiveKitAdmin{rooms: map[string][]calls.LiveKitParticipant{}})
	fed := &fakeFed{}
	s.SetFederationClient(fed)

	ctx := context.Background()
	alice, err := s.store.CreateUser(ctx, "alice@test.local", "alice", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	chat, err := s.store.CreateGroupChat(ctx, "team", alice.ID, []string{"bob:remote.test"}, "")
	if err != nil {
		t.Fatal(err)
	}

	if _, err := s.JoinFederatedGroupCall(ctx, "remote.test", "bob:remote.test", chat.ID, "Bob"); err != nil {
		t.Fatal(err)
	}

	method, urlStr, body := fed.lastRequest()
	if method != http.MethodPost || urlStr != "https://remote.test/api/federated/groups/"+chat.ID+"/call/events" {
		t.Fatalf("request = %s %s", method, urlStr)
	}
	payload := body.(map[string]any)
	if payload["type"] != "started" || payload["startedByName"] != "Bob" {
		t.Fatalf("payload = %+v", payload)
	}
}

func TestApplyFederatedStartedEventStoresCardAndNotifies(t *testing.T) {
	s := newFedTestService(t)
	recorder := &eventRecorder{}
	s.events = recorder
	ctx := context.Background()
	started := time.Now().UTC().Add(-10 * time.Second)

	chat := &model.Chat{
		ID: "chat-1", Type: chatTypeGroup,
		Members: []string{"alice:localhost:8080", "bob:remote.test"},
		RemoteServer: "remote.test", CreatedAt: started,
	}
	if err := s.store.CreateRemoteChat(ctx, chat); err != nil {
		t.Fatal(err)
	}
	card := &model.Message{
		ID: "card-1", ChatID: chat.ID, FromID: "bob:remote.test", FromNick: "Bob",
		Kind: model.MessageKindGroupCall, CallID: "call-1", CreatedAt: started,
	}
	err := s.ApplyFederatedGroupCallEvent(ctx, "remote.test", &FederatedGroupCallEvent{
		Type: "started",
		Call: GroupCallView{
			ID: "call-1", ChatID: chat.ID, Room: "chat:" + chat.ID,
			StartedBy: "bob:remote.test", StartedAt: started,
			Status: model.GroupCallStatusActive, ParticipantIDs: []string{"bob:remote.test"},
		},
		Card: card, StartedByName: "Bob",
	})
	if err != nil {
		t.Fatal(err)
	}

	if _, err := s.store.GetMessage(ctx, chat.ID, "card-1"); err != nil {
		t.Fatalf("card missing: %v", err)
	}
	var startedEvent bool
	for _, event := range recorder.all() {
		if event.Event.Event == eventGroupCallStarted {
			startedEvent = true
		}
	}
	if !startedEvent {
		t.Fatal("group_call_started was not relayed")
	}
}

func TestApplyFederatedStaleStartedUsesUpdated(t *testing.T) {
	s := newFedTestService(t)
	recorder := &eventRecorder{}
	s.events = recorder
	ctx := context.Background()
	started := time.Now().UTC().Add(-10 * time.Minute)

	chat := &model.Chat{
		ID: "chat-1", Type: chatTypeGroup,
		Members: []string{"alice:localhost:8080", "bob:remote.test"},
		RemoteServer: "remote.test", CreatedAt: started,
	}
	if err := s.store.CreateRemoteChat(ctx, chat); err != nil {
		t.Fatal(err)
	}
	card := &model.Message{
		ID: "card-1", ChatID: chat.ID, FromID: "bob:remote.test", FromNick: "Bob",
		Kind: model.MessageKindGroupCall, CallID: "call-1", CreatedAt: started,
	}
	if err := s.ApplyFederatedGroupCallEvent(ctx, "remote.test", &FederatedGroupCallEvent{
		Type: "started",
		Call: GroupCallView{
			ID: "call-1", ChatID: chat.ID, Room: "chat:" + chat.ID,
			StartedBy: "bob:remote.test", StartedAt: started,
			Status: model.GroupCallStatusActive, ParticipantIDs: []string{"bob:remote.test"},
		},
		Card: card, StartedByName: "Bob",
	}); err != nil {
		t.Fatal(err)
	}

	for _, event := range recorder.all() {
		if event.Event.Event == eventGroupCallStarted {
			t.Fatal("a stale start must not produce group_call_started")
		}
	}
}

func TestApplyFederatedUpdatedIgnoresEndedReplica(t *testing.T) {
	s := newFedTestService(t)
	ctx := context.Background()
	ended := time.Now().UTC()

	if err := s.store.CreateRemoteChat(ctx, &model.Chat{
		ID: "chat-1", Type: chatTypeGroup,
		Members: []string{"alice:localhost:8080", "bob:remote.test"},
		RemoteServer: "remote.test", CreatedAt: ended.Add(-time.Minute),
	}); err != nil {
		t.Fatal(err)
	}
	if err := s.store.UpsertFederatedGroupCall(ctx, &model.GroupCall{
		ID: "call-1", ChatID: "chat-1", Room: "chat:chat-1",
		StartedBy: "bob:remote.test", StartedAt: ended.Add(-time.Minute),
		EndedAt: &ended, Status: model.GroupCallStatusEnded, OwnerServer: "remote.test",
	}); err != nil {
		t.Fatal(err)
	}

	if err := s.ApplyFederatedGroupCallEvent(ctx, "remote.test", &FederatedGroupCallEvent{
		Type: "updated",
		Call: GroupCallView{
			ID: "call-1", ChatID: "chat-1", Room: "chat:chat-1",
			StartedBy: "bob:remote.test", StartedAt: ended.Add(-time.Minute),
			Status: model.GroupCallStatusActive,
		},
	}); err != nil {
		t.Fatal(err)
	}

	call, ok := s.store.GetGroupCall(ctx, "call-1")
	if !ok || call.Status != model.GroupCallStatusEnded {
		t.Fatalf("call = %+v", call)
	}
}

func TestPutGroupCallKeyFederatesOwnerVersion(t *testing.T) {
	s := newTestService(t)
	s.cfg.LiveKit = config.LiveKitConfig{
		Enabled: true, URL: "wss://livekit.example.com",
		APIKey: "k", APISecret: "0123456789abcdef0123456789abcdef",
	}
	s.SetLiveKitAdmin(&fakeLiveKitAdmin{rooms: map[string][]calls.LiveKitParticipant{}})
	fed := &fakeFed{}
	s.SetFederationClient(fed)

	ctx := context.Background()
	alice, err := s.store.CreateUser(ctx, "alice@test.local", "alice", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	chat, err := s.store.CreateGroupChat(ctx, "team", alice.ID, []string{"bob:remote.test"}, "")
	if err != nil {
		t.Fatal(err)
	}
	join, err := s.JoinFederatedGroupCall(ctx, "remote.test", "bob:remote.test", chat.ID, "Bob")
	if err != nil {
		t.Fatal(err)
	}

	if err := s.PutGroupCallKey(ctx, alice.ID, join.Call.ID, 1, `[{"keyId":"alice:localhost:8080"}]`); err != nil {
		t.Fatal(err)
	}
	method, urlStr, body := fed.lastRequest()
	if method != http.MethodPost || urlStr != "https://remote.test/api/federated/group-calls/"+join.Call.ID+"/key-event" {
		t.Fatalf("request = %s %s", method, urlStr)
	}
	payload := body.(map[string]any)
	if payload["version"] != 1 {
		t.Fatalf("payload = %+v", payload)
	}
}

func TestLatestGroupCallKeyProxiesReplica(t *testing.T) {
	s, _, fed, chatID := newFedGroupCallService(t)
	if err := s.store.UpsertFederatedGroupCall(context.Background(), &model.GroupCall{
		ID: "call-1", ChatID: chatID, Room: "chat:" + chatID,
		StartedBy: "bob:localhost:8080", StartedAt: time.Now().UTC(),
		Status: model.GroupCallStatusActive, OwnerServer: "remote.test",
	}); err != nil {
		t.Fatal(err)
	}
	fed.responseBody = []byte(`{"version":2,"envelopes":[{"keyId":"bob:localhost:8080"}]}`)

	key, err := s.LatestGroupCallKey(context.Background(), "bob:localhost:8080", "call-1")
	if err != nil {
		t.Fatal(err)
	}
	if key.Version != 2 || key.Envelopes == "" {
		t.Fatalf("key = %+v", key)
	}
	method, urlStr, _ := fed.lastRequest()
	if method != http.MethodGet || urlStr != "https://remote.test/api/federated/group-calls/call-1/key?userId=bob%3Alocalhost%3A8080" {
		t.Fatalf("request = %s %s", method, urlStr)
	}
}
```

- [ ] **Step 2: Run the tests to verify they fail**

```bash
cd backend && go test ./service/ -run 'TestOwnerJoinFederatesStarted|TestApplyFederated|TestPutGroupCallKeyFederates|TestLatestGroupCallKeyProxiesReplica' -count=1
```

Expected: `FederatedGroupCallEvent undefined`, no federated request, key proxy missing.

- [ ] **Step 3: Extend the local event payload and push**

In `backend/service/group_calls_webhook.go`:

```go
type groupCallStartedEvent struct {
	Call          GroupCallView `json:"call"`
	CardMessageID string        `json:"cardMessageId"`
	StartedByName string        `json:"startedByName,omitempty"`
}
```

Change `notifyGroupCallStarted`:

```go
func (s *Service) notifyGroupCallStarted(ctx context.Context, chat *model.Chat, call *model.GroupCall, card *model.Message, view *GroupCallView) {
	started := groupCallStartedEvent{
		Call: *view, CardMessageID: card.ID, StartedByName: card.FromNick,
	}
	card.GroupCall = view

	for _, memberID := range chat.Members {
		s.sendEvent(memberID, sse.Event{Event: eventNewMessage, Data: card})
		s.sendEvent(memberID, sse.Event{Event: eventGroupCallStarted, Data: started})
	}

	s.pushGroupCallStarted(ctx, chat, call, card)
	s.federateGroupCallStarted(ctx, chat, call, card, view)
}
```

Change `pushGroupCallStarted` to use the card author and not the local profile lookup:

```go
	fromNick := card.FromNick
	if fromNick == "" {
		fromNick = call.StartedBy
	}
```

Change `broadcastGroupCall`:

```go
func (s *Service) broadcastGroupCall(ctx context.Context, chatID, event string, data any) {
	chat, ok := s.store.GetChat(ctx, chatID)
	if !ok {
		return
	}
	for _, memberID := range chat.Members {
		s.sendEvent(memberID, sse.Event{Event: event, Data: data})
	}
	if view, ok := data.(GroupCallView); ok {
		s.federateGroupCallEvent(ctx, chat, event, view)
	}
}
```

In `groupCallParticipantsChanged`, persist the snapshot before broadcasting:

```go
	view := groupCallView(updated)
	view.ParticipantCount = len(participants)
	view.ParticipantIDs = groupCallParticipantIDs(participants, "", true)
	view.RekeyBy = groupCallRekeyBy(participants, call.StartedBy)
	if err := s.store.UpdateGroupCallParticipants(ctx, updated.ID, view.ParticipantIDs, view.ParticipantCount); err != nil {
		log().Warn("failed to persist group call participants", "call", updated.ID, "err", err)
	}
	s.broadcastGroupCall(ctx, updated.ChatID, eventGroupCallUpdated, view)
```

Apply the same participant snapshot update in `groupCallMembershipChanged` and `finishGroupCall` is not needed (ended).

Important cross-task guard: `groupCallMembershipChanged` must not query the local
SFU for a replica. After loading the active call, if
`s.groupCallIsReplica(call)`, broadcast the stored `groupCallView(call)` and
return; the owner's `updated` will carry the new snapshot. Otherwise a leave in
a federated group would overwrite the replica snapshot with an empty local SFU
list.

Also in `RemoveChatMember` (`backend/service/chat.go`), call
`s.livekit.RemoveParticipant` only for a non-replica call:

```go
if call, ok := s.store.GetActiveGroupCall(ctx, chatID); ok && !s.groupCallIsReplica(call) {
    // existing RemoveParticipant
}
```

The owner removes the participant from its own SFU; the replica must not try to
remove a participant from a room it does not host.

- [ ] **Step 4: Add the federation helpers and event application**

Append to `backend/service/group_calls_federated.go`. Add `strings` to its
imports (it is used by `federateGroupCallEvent`):

```go
type FederatedGroupCallEvent struct {
	Type          string        `json:"type"`
	Call          GroupCallView `json:"call"`
	Card          *model.Message `json:"card,omitempty"`
	StartedByName string        `json:"startedByName,omitempty"`
}

func (s *Service) federateGroupCallStarted(ctx context.Context, chat *model.Chat, call *model.GroupCall, card *model.Message, view *GroupCallView) {
	if chat.RemoteServer != "" || s.fed == nil {
		return
	}
	body := map[string]any{
		"type":          "started",
		"call":          *view,
		"card":          card,
		"startedByName": card.FromNick,
	}
	path := "/api/federated/groups/" + url.PathEscape(chat.ID) + "/call/events"
	for _, domain := range s.remoteGroupCallDomains(chat) {
		s.queueFederation(ctx, domain, http.MethodPost, path, body)
	}
}

func (s *Service) federateGroupCallEvent(ctx context.Context, chat *model.Chat, event string, view GroupCallView) {
	if chat.RemoteServer != "" || s.fed == nil {
		return
	}
	typ := strings.TrimPrefix(event, "group_call_")
	if typ != "updated" && typ != "ended" {
		return
	}
	body := map[string]any{"type": typ, "call": view}
	path := "/api/federated/groups/" + url.PathEscape(chat.ID) + "/call/events"
	for _, domain := range s.remoteGroupCallDomains(chat) {
		if typ == "updated" {
			s.postEphemeralGroupCallEvent(ctx, domain, path, body)
			continue
		}
		s.queueFederation(ctx, domain, http.MethodPost, path, body)
	}
}

func (s *Service) postEphemeralGroupCallEvent(ctx context.Context, domain, path string, body any) {
	if poster, ok := s.fed.(interface {
		Post(context.Context, string, string, any)
	}); ok {
		poster.Post(context.WithoutCancel(ctx), domain, path, body)
		return
	}
	if _, err := s.fed.Request(ctx, http.MethodPost, s.fed.URL(domain, path), body); err != nil {
		log().Warn("ephemeral group call event failed", "domain", domain, "err", err)
	}
}

func (s *Service) remoteGroupCallDomains(chat *model.Chat) []string {
	seen := make(map[string]struct{})
	out := make([]string, 0)
	for _, memberID := range chat.Members {
		domain := s.remoteServerFromID(memberID)
		if domain == "" || domain == s.ServerDomain() {
			continue
		}
		if _, ok := seen[domain]; ok {
			continue
		}
		seen[domain] = struct{}{}
		out = append(out, domain)
	}
	return out
}

func (s *Service) federateGroupCallKey(ctx context.Context, chat *model.Chat, callID string, version int, envelopes string) {
	if chat.RemoteServer != "" || s.fed == nil {
		return
	}
	body := map[string]any{
		"chatId":    chat.ID,
		"version":   version,
		"envelopes": json.RawMessage(envelopes),
	}
	path := "/api/federated/group-calls/" + url.PathEscape(callID) + "/key-event"
	for _, domain := range s.remoteGroupCallDomains(chat) {
		s.queueFederation(ctx, domain, http.MethodPost, path, body)
	}
}

func (s *Service) ApplyFederatedGroupCallEvent(ctx context.Context, peer string, event *FederatedGroupCallEvent) error {
	chat, ok := s.store.GetChat(ctx, event.Call.ChatID)
	if !ok {
		return ErrChatNotFound
	}
	if chat.RemoteServer != peer {
		return ErrNotParticipant
	}

	call := &model.GroupCall{
		ID: event.Call.ID, ChatID: event.Call.ChatID, Room: event.Call.Room,
		StartedBy: event.Call.StartedBy, StartedAt: event.Call.StartedAt,
		EndedAt: event.Call.EndedAt, Status: event.Call.Status,
		PeakParticipants: event.Call.PeakParticipants, EndReason: event.Call.EndReason,
		OwnerServer: peer, ParticipantIDs: event.Call.ParticipantIDs,
	}

	switch event.Type {
	case "started":
		if event.Call.Status != model.GroupCallStatusActive || event.Card == nil {
			return ErrInvalidGroupCallEvent
		}
		if event.Card.ID == "" || event.Card.ChatID != chat.ID ||
			event.Card.CallID != event.Call.ID || event.Card.FromID != event.Call.StartedBy ||
			event.Card.Kind != model.MessageKindGroupCall {
			return ErrInvalidGroupCallEvent
		}
		if err := s.store.UpsertFederatedGroupCall(ctx, call); err != nil {
			if errors.Is(err, store.ErrGroupCallStale) {
				return nil
			}
			return err
		}
		inserted, err := s.store.UpsertGroupCallCard(ctx, event.Card)
		if err != nil {
			return err
		}
		if inserted {
			for _, memberID := range chat.Members {
				s.sendEvent(memberID, sse.Event{Event: eventNewMessage, Data: event.Card})
			}
		}
		view := groupCallView(call)
		if time.Since(call.StartedAt) > 2*time.Minute {
			s.broadcastGroupCall(ctx, chat.ID, eventGroupCallUpdated, view)
			return nil
		}
		started := groupCallStartedEvent{
			Call: view, CardMessageID: event.Card.ID, StartedByName: event.StartedByName,
		}
		for _, memberID := range chat.Members {
			s.sendEvent(memberID, sse.Event{Event: eventGroupCallStarted, Data: started})
		}
		s.pushGroupCallStarted(ctx, chat, call, event.Card)
	case "updated":
		if event.Call.Status != model.GroupCallStatusActive {
			return ErrInvalidGroupCallEvent
		}
		if existing, ok := s.store.GetGroupCall(ctx, event.Call.ID); ok && existing.Status == model.GroupCallStatusEnded {
			return nil
		}
		if err := s.store.UpsertFederatedGroupCall(ctx, call); err != nil {
			if errors.Is(err, store.ErrGroupCallStale) {
				return nil
			}
			return err
		}
		s.broadcastGroupCall(ctx, chat.ID, eventGroupCallUpdated, groupCallView(call))
	case "ended":
		if event.Call.Status != model.GroupCallStatusEnded {
			return ErrInvalidGroupCallEvent
		}
		if existing, ok := s.store.GetGroupCall(ctx, event.Call.ID); ok {
			endedAt := time.Now().UTC()
			if event.Call.EndedAt != nil {
				endedAt = *event.Call.EndedAt
			}
			if ended, ok := s.store.EndGroupCall(ctx, existing.ID, event.Call.EndReason, endedAt); ok {
				s.broadcastGroupCall(ctx, chat.ID, eventGroupCallEnded, groupCallView(ended))
			}
			return nil
		}
		if err := s.store.UpsertFederatedGroupCall(ctx, call); err != nil {
			return err
		}
		s.broadcastGroupCall(ctx, chat.ID, eventGroupCallEnded, groupCallView(call))
	default:
		return ErrInvalidGroupCallEvent
	}

	return nil
}

func (s *Service) ApplyFederatedGroupCallKeyEvent(ctx context.Context, peer, chatID, callID string, version int, envelopes json.RawMessage) error {
	chat, ok := s.store.GetChat(ctx, chatID)
	if !ok {
		return ErrChatNotFound
	}
	if chat.RemoteServer != peer {
		return ErrNotParticipant
	}
	call, ok := s.store.GetGroupCall(ctx, callID)
	if !ok || call.ChatID != chatID {
		return ErrGroupCallNotFound
	}
	if call.Status != model.GroupCallStatusActive {
		return ErrGroupCallNotActive
	}
	event := groupCallKeyEvent{CallID: callID, Version: version, Envelopes: envelopes}
	for _, memberID := range chat.Members {
		s.sendEvent(memberID, sse.Event{Event: eventGroupCallKey, Data: event})
	}
	return nil
}
```

- [ ] **Step 5: Run the event tests**

```bash
cd backend && go test ./service/ -run 'TestOwnerJoinFederatesStarted|TestApplyFederated' -count=1
```

Expected: PASS.

- [ ] **Step 6: Proxy the key and fan it out**

In `backend/service/group_calls.go` add to the error block:

```go
	// ErrInvalidGroupCallEvent rejects a malformed federated event.
	ErrInvalidGroupCallEvent = errors.New("invalid federated group call event")
```

In `PutGroupCallKey`, after validation and before `store.PutGroupCallKey`:

```go
	if s.groupCallIsReplica(call) {
		return s.putFederatedGroupCallKey(ctx, userID, call, version, envelopes)
	}
```

After the local SSE loop add:

```go
	s.federateGroupCallKey(ctx, chat, callID, version, envelopes)
```

In `LatestGroupCallKey`, after the membership check:

```go
	if s.groupCallIsReplica(call) {
		return s.getFederatedGroupCallKey(ctx, userID, call)
	}
```

Add to `group_calls_federated.go`:

```go
func (s *Service) putFederatedGroupCallKey(ctx context.Context, userID string, call *model.GroupCall, version int, envelopes string) error {
	if s.fed == nil {
		return ErrGroupCallNotFederated
	}
	body := map[string]any{
		"userId":    userID,
		"version":   version,
		"envelopes": json.RawMessage(envelopes),
	}
	path := "/api/federated/group-calls/" + url.PathEscape(call.ID) + "/key"
	if _, err := s.fed.Request(ctx, http.MethodPut, s.fed.URL(call.OwnerServer, path), body); err != nil {
		return mapFederatedGroupCallError(err)
	}
	return nil
}

func (s *Service) getFederatedGroupCallKey(ctx context.Context, userID string, call *model.GroupCall) (*model.GroupCallKey, error) {
	if s.fed == nil {
		return nil, ErrGroupCallNotFederated
	}
	path := "/api/federated/group-calls/" + url.PathEscape(call.ID) +
		"/key?userId=" + url.QueryEscape(userID)
	data, err := s.fed.Request(ctx, http.MethodGet, s.fed.URL(call.OwnerServer, path), nil)
	if err != nil {
		return nil, mapFederatedGroupCallError(err)
	}
	var body struct {
		Version   int             `json:"version"`
		Envelopes json.RawMessage `json:"envelopes"`
	}
	if err := json.Unmarshal(data, &body); err != nil {
		return nil, ErrGroupCallUnavailable
	}
	return &model.GroupCallKey{
		CallID: call.ID, Version: body.Version, Envelopes: string(body.Envelopes),
	}, nil
}
```

- [ ] **Step 7: Run the key and event tests**

```bash
cd backend && go test ./service/ -run 'TestOwnerJoinFederatesStarted|TestApplyFederated|TestPutGroupCallKeyFederates|TestLatestGroupCallKeyProxiesReplica' -count=1
```

Expected: PASS.

- [ ] **Step 8: Commit (only with explicit user permission)**

```bash
git add backend/service/group_calls.go backend/service/group_calls_webhook.go \
  backend/service/group_calls_federated.go backend/service/group_calls_federated_test.go \
  backend/service/group_calls_test.go
git commit -m "feat(calls): federate group-call events, push and keys"
```

---

### Task 6: Federated group-call transport

**Files:**
- Add: `backend/transport/federated_group_calls.go`
- Modify: `backend/transport/federated.go:27-33`
- Modify: `backend/transport/errors.go:432-505`
- Test: `backend/transport/federated_group_calls_test.go`
- Test: `backend/transport/errors_test.go`

- [ ] **Step 1: Write the failing tests**

Create `backend/transport/federated_group_calls_test.go`:

```go
package transport

import (
	"context"
	"net/http"
	"testing"
	"time"

	"github.com/danielgtaylor/huma/v2"

	"fast_chat/model"
	"fast_chat/service"
	"fast_chat/store"
)

func newFederatedGroupCallsTestServer(t *testing.T, server string) (huma.API, *store.Store, *service.Service) {
	t.Helper()
	st := newTestStore(t)
	svc := newTestService(st, newTestHub())
	api := newTestAPI(newTestMux())
	api.UseMiddleware(func(ctx huma.Context, next func(huma.Context)) {
		next(huma.WithValue(ctx, federatedServerKey{}, server))
	})
	registerFederatedGroupCalls(api, st, svc)
	return api, st, svc
}

func createFederatedGroupChat(t *testing.T, st *store.Store) string {
	t.Helper()
	alice := createGroupCallUser(t, st, "alice")
	chat, err := st.CreateGroupChat(context.Background(), "team", alice.ID, []string{"bob:remote.test"}, "")
	if err != nil {
		t.Fatal(err)
	}
	return chat.ID
}

func TestFederatedGroupCallJoinRequiresOwnerAndPeerDomain(t *testing.T) {
	api, st, _ := newFederatedGroupCallsTestServer(t, "remote.test")
	chatID := createFederatedGroupChat(t, st)
	body := `{"userId":"bob:remote.test","displayName":"Bob"}`

	rec := doFedJSON(t, api, http.MethodPost, "/api/federated/groups/"+chatID+"/call/join", body)
	if rec.Code != http.StatusServiceUnavailable {
		t.Fatalf("join without livekit = %d: %s", rec.Code, rec.Body.String())
	}

	foreign := `{"userId":"bob:other.test","displayName":"Bob"}`
	rec = doFedJSON(t, api, http.MethodPost, "/api/federated/groups/"+chatID+"/call/join", foreign)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("foreign domain = %d: %s", rec.Code, rec.Body.String())
	}
}

func TestFederatedGroupCallEventRequiresOwnerPeer(t *testing.T) {
	api, st, _ := newFederatedGroupCallsTestServer(t, "remote.test")
	chat, err := st.CreateRemoteChat(context.Background(), &model.Chat{
		ID: "chat-1", Type: "group",
		Members:      []string{"alice:localhost:8080", "bob:remote.test"},
		RemoteServer: "remote.test", CreatedAt: time.Now().UTC(),
	})
	if err != nil {
		t.Fatal(err)
	}
	body := `{"type":"updated","call":{"id":"call-1","chatId":"` + chat.ID + `","status":"active"}}`

	rec := doFedJSON(t, api, http.MethodPost, "/api/federated/groups/"+chat.ID+"/call/events", body)
	if rec.Code != http.StatusOK {
		t.Fatalf("owner event = %d: %s", rec.Code, rec.Body.String())
	}

	rec = doFedJSON(t, api, http.MethodPost, "/api/federated/groups/missing/call/events", body)
	if rec.Code != http.StatusNotFound {
		t.Fatalf("missing chat = %d: %s", rec.Code, rec.Body.String())
	}
}
```

Task 4 already added `ErrGroupCallBotMember`, `ErrGroupCallNotFederated` and the
`not-participant` code on `ErrNotParticipant`; do not add them again. Only the
remaining row goes to `backend/transport/errors_test.go`:

```go
		{service.ErrInvalidGroupCallEvent, "invalid-group-call-event", http.StatusBadRequest},
```

- [ ] **Step 2: Run the tests to verify they fail**

```bash
cd backend && go test ./transport/ -run 'TestFederatedGroupCall' -count=1
```

Expected: `undefined: registerFederatedGroupCalls`; errors test fails on missing mappings.

- [ ] **Step 3: Implement the routes**

Create `backend/transport/federated_group_calls.go`:

```go
package transport

import (
	"context"
	"encoding/json"
	"net/http"

	"github.com/danielgtaylor/huma/v2"

	"fast_chat/model"
	"fast_chat/service"
	"fast_chat/store"
)

const msgCallNotFound = "call not found"

func registerFederatedGroupCalls(api huma.API, st *store.Store, svc *service.Service) {
	huma.Register(api, huma.Operation{
		OperationID: "federated-group-call-join",
		Method:      http.MethodPost,
		Path:        "/api/federated/groups/{chatId}/call/join",
		Security:    fedSecurity,
	}, func(ctx context.Context, input *federatedGroupCallJoinInput) (*groupCallJoinOutput, error) {
		peer := federatedServerFromContext(ctx)
		if _, err := federatedOwnerGroupChat(ctx, st, input.ChatID); err != nil {
			return nil, err
		}
		if !service.UserIDBelongsToServer(input.Body.UserID, peer) {
			return nil, &statusError{ErrorMessage: msgUserNotRemote, code: http.StatusForbidden}
		}
		join, err := svc.JoinFederatedGroupCall(ctx, peer, input.Body.UserID, input.ChatID, input.Body.DisplayName)
		if err != nil {
			return nil, federatedOrInternalError(err)
		}
		out := &groupCallJoinOutput{}
		out.Body.Call = join.Call
		out.Body.Token = join.Token
		out.Body.LiveKitURL = join.LiveKitURL
		return out, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "federated-group-call-read",
		Method:      http.MethodGet,
		Path:        "/api/federated/groups/{chatId}/call",
		Security:    fedSecurity,
	}, func(ctx context.Context, input *federatedGroupCallReadInput) (*groupCallForChatOutput, error) {
		peer := federatedServerFromContext(ctx)
		if _, err := federatedOwnerGroupChat(ctx, st, input.ChatID); err != nil {
			return nil, err
		}
		if !service.UserIDBelongsToServer(input.UserID, peer) {
			return nil, &statusError{ErrorMessage: msgUserNotRemote, code: http.StatusForbidden}
		}
		call, found, err := svc.GroupCallForChat(ctx, input.UserID, input.ChatID)
		if err != nil {
			return nil, federatedOrInternalError(err)
		}
		out := &groupCallForChatOutput{}
		if found {
			out.Body.Call = call
		}
		return out, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "federated-group-call-event",
		Method:      http.MethodPost,
		Path:        "/api/federated/groups/{chatId}/call/events",
		Security:    fedSecurity,
	}, func(ctx context.Context, input *federatedGroupCallEventInput) (*statusOutput, error) {
		peer := federatedServerFromContext(ctx)
		chat, err := federatedReplicaGroupChat(ctx, st, input.ChatID)
		if err != nil {
			return nil, err
		}
		if input.Body.Call.ChatID != chat.ID {
			return nil, &statusError{ErrorMessage: "call chat mismatch", code: http.StatusBadRequest}
		}
		if err := svc.ApplyFederatedGroupCallEvent(ctx, peer, &input.Body); err != nil {
			return nil, federatedOrInternalError(err)
		}
		return okStatus(), nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "federated-group-call-key-event",
		Method:      http.MethodPost,
		Path:        "/api/federated/group-calls/{callId}/key-event",
		Security:    fedSecurity,
	}, func(ctx context.Context, input *federatedGroupCallKeyEventInput) (*statusOutput, error) {
		peer := federatedServerFromContext(ctx)
		if err := svc.ApplyFederatedGroupCallKeyEvent(ctx, peer, input.Body.ChatID, input.CallID, input.Body.Version, input.Body.Envelopes); err != nil {
			return nil, federatedOrInternalError(err)
		}
		return okStatus(), nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "federated-group-call-get-key",
		Method:      http.MethodGet,
		Path:        "/api/federated/group-calls/{callId}/key",
		Security:    fedSecurity,
	}, func(ctx context.Context, input *federatedGroupCallGetKeyInput) (*groupCallKeyOutput, error) {
		peer := federatedServerFromContext(ctx)
		if err := federatedOwnerCallKeyAccess(ctx, st, input.CallID, input.UserID, peer); err != nil {
			return nil, err
		}
		key, err := svc.LatestGroupCallKey(ctx, input.UserID, input.CallID)
		if err != nil {
			return nil, federatedOrInternalError(err)
		}
		out := &groupCallKeyOutput{}
		out.Body.Version = key.Version
		out.Body.Envelopes = json.RawMessage(key.Envelopes)
		return out, nil
	})

	huma.Register(api, huma.Operation{
		OperationID: "federated-group-call-put-key",
		Method:      http.MethodPut,
		Path:        "/api/federated/group-calls/{callId}/key",
		Security:    fedSecurity,
	}, func(ctx context.Context, input *federatedGroupCallPutKeyInput) (*statusOutput, error) {
		peer := federatedServerFromContext(ctx)
		if err := federatedOwnerCallKeyAccess(ctx, st, input.CallID, input.Body.UserID, peer); err != nil {
			return nil, err
		}
		if err := svc.PutGroupCallKey(ctx, input.Body.UserID, input.CallID, input.Body.Version, string(input.Body.Envelopes)); err != nil {
			return nil, federatedOrInternalError(err)
		}
		return okStatus(), nil
	})
}

func federatedOwnerGroupChat(ctx context.Context, st *store.Store, chatID string) (*model.Chat, error) {
	chat, ok := st.GetChat(ctx, chatID)
	if !ok {
		return nil, &statusError{ErrorMessage: msgChatNotFound, code: http.StatusNotFound}
	}
	if chat.Type != chatTypeGroup {
		return nil, &statusError{ErrorMessage: msgNotGroup, code: http.StatusBadRequest}
	}
	if chat.RemoteServer != "" {
		return nil, &statusError{ErrorMessage: msgNotMember, code: http.StatusForbidden}
	}
	return chat, nil
}

func federatedReplicaGroupChat(ctx context.Context, st *store.Store, chatID string) (*model.Chat, error) {
	chat, ok := st.GetChat(ctx, chatID)
	if !ok {
		return nil, &statusError{ErrorMessage: msgChatNotFound, code: http.StatusNotFound}
	}
	if chat.Type != chatTypeGroup {
		return nil, &statusError{ErrorMessage: msgNotGroup, code: http.StatusBadRequest}
	}
	if chat.RemoteServer == "" || chat.RemoteServer != federatedServerFromContext(ctx) {
		return nil, &statusError{ErrorMessage: msgNotMember, code: http.StatusForbidden}
	}
	return chat, nil
}

func federatedOwnerCallKeyAccess(ctx context.Context, st *store.Store, callID, userID, peer string) error {
	if !service.UserIDBelongsToServer(userID, peer) {
		return &statusError{ErrorMessage: msgUserNotRemote, code: http.StatusForbidden}
	}
	call, ok := st.GetGroupCall(ctx, callID)
	if !ok {
		return &statusError{ErrorMessage: msgCallNotFound, code: http.StatusNotFound}
	}
	chat, ok := st.GetChat(ctx, call.ChatID)
	if !ok {
		return &statusError{ErrorMessage: msgChatNotFound, code: http.StatusNotFound}
	}
	if chat.RemoteServer != "" || !service.IsMember(chat, userID) {
		return &statusError{ErrorMessage: msgNotMember, code: http.StatusForbidden}
	}
	return nil
}

type federatedGroupCallJoinInput struct {
	ChatID string `path:"chatId"`
	Body   struct {
		UserID      string `json:"userId"`
		DisplayName string `json:"displayName"`
	}
}

type federatedGroupCallReadInput struct {
	ChatID string `path:"chatId"`
	UserID string `query:"userId"`
}

type federatedGroupCallEventInput struct {
	ChatID string `path:"chatId"`
	Body   service.FederatedGroupCallEvent
}

type federatedGroupCallKeyEventInput struct {
	CallID string `path:"callId"`
	Body   struct {
		ChatID    string          `json:"chatId"`
		Version   int             `json:"version" minimum:"1"`
		Envelopes json.RawMessage `json:"envelopes"`
	}
}

type federatedGroupCallGetKeyInput struct {
	CallID string `path:"callId"`
	UserID string `query:"userId"`
}

type federatedGroupCallPutKeyInput struct {
	CallID string `path:"callId"`
	Body   struct {
		UserID    string          `json:"userId"`
		Version   int             `json:"version" minimum:"1"`
		Envelopes json.RawMessage `json:"envelopes"`
	}
}
```

- [ ] **Step 4: Register the routes**

In `backend/transport/federated.go` inside `RegisterFederated` add:

```go
	registerFederatedGroupCalls(api, st, svc)
```

- [ ] **Step 5: Map the new errors**

The `ErrGroupCallBotMember`, `ErrGroupCallNotFederated` and `not-participant`
pairs are already in Task 4; do not add them twice. Only the
`ErrInvalidGroupCallEvent` pair remains in `backend/transport/errors.go`:

```go
	{
		sentinel: service.ErrInvalidGroupCallEvent,
		target: &statusError{
			ErrorMessage: service.ErrInvalidGroupCallEvent.Error(),
			ErrorCode:    "invalid-group-call-event",
			code:         http.StatusBadRequest,
		},
	},
```

Update `backend/transport/errors_test.go` accordingly. The expected codes for
the Task 6 matrix are `invalid-group-call-event`, plus the already-existing
`not-participant` and `group-call-not-federated`.

- [ ] **Step 6: Run the transport tests**

```bash
cd backend && go test ./transport/ -run 'TestFederatedGroupCall|TestErrorMapping' -count=1
```

Expected: PASS.

- [ ] **Step 7: Commit (only with explicit user permission)**

```bash
git add backend/transport/federated_group_calls.go backend/transport/federated.go \
  backend/transport/errors.go backend/transport/federated_group_calls_test.go \
  backend/transport/errors_test.go
git commit -m "feat(transport): federated group-call routes"
```

---

### Task 7: Replica reconcile and chat-deletion cleanup

**Files:**
- Modify: `backend/service/group_calls_webhook.go:208-253`
- Modify: `backend/service/federation.go:860-872`
- Modify: `backend/store/group_calls.go`
- Test: `backend/service/group_calls_webhook_test.go`
- Test: `backend/service/federation_test.go`

- [ ] **Step 1: Write the failing tests**

Add to `backend/service/group_calls_webhook_test.go`:

```go
func TestReconcileEndsStaleReplicaCall(t *testing.T) {
	s := newGroupCallService(t)
	ctx := context.Background()
	started := time.Now().UTC().Add(-5 * time.Hour)

	if err := s.store.CreateRemoteChat(ctx, &model.Chat{
		ID: "chat-replica", Type: chatTypeGroup, Name: "team",
		Members:      []string{"alice:localhost:8080", "bob:remote.test"},
		RemoteServer: "remote.test", CreatedAt: started,
	}); err != nil {
		t.Fatal(err)
	}
	if err := s.store.UpsertFederatedGroupCall(ctx, &model.GroupCall{
		ID: "call-1", ChatID: "chat-replica", Room: "chat:chat-replica",
		StartedBy: "bob:remote.test", StartedAt: started,
		Status: model.GroupCallStatusActive, OwnerServer: "remote.test",
		ParticipantIDs: []string{"bob:remote.test"},
	}); err != nil {
		t.Fatal(err)
	}

	s.reconcileGroupCalls(ctx)

	call, ok := s.store.GetGroupCall(ctx, "call-1")
	if !ok || call.Status != model.GroupCallStatusEnded || call.EndReason != "replica_stale" {
		t.Fatalf("call = %+v", call)
	}
}
```

Add to `backend/service/federation_test.go`:

```go
func TestDeleteFederatedGroupDropsGroupCalls(t *testing.T) {
	s := newFedTestService(t)
	ctx := context.Background()
	started := time.Now().UTC()

	chat := &model.Chat{
		ID: "chat-1", Type: chatTypeGroup, Members: []string{"alice:localhost:8080", "bob:remote.test"},
		RemoteServer: "remote.test", CreatedAt: started,
	}
	if err := s.store.CreateRemoteChat(ctx, chat); err != nil {
		t.Fatal(err)
	}
	if err := s.store.UpsertFederatedGroupCall(ctx, &model.GroupCall{
		ID: "call-1", ChatID: chat.ID, Room: "chat:" + chat.ID,
		StartedBy: "bob:remote.test", StartedAt: started,
		Status: model.GroupCallStatusActive, OwnerServer: "remote.test",
	}); err != nil {
		t.Fatal(err)
	}

	if err := s.DeleteFederatedGroup(ctx, chat); err != nil {
		t.Fatal(err)
	}
	if _, ok := s.store.GetGroupCall(ctx, "call-1"); ok {
		t.Fatal("the group-call replica survived chat deletion")
	}
}
```

- [ ] **Step 2: Run the tests to verify they fail**

```bash
cd backend && go test ./service/ -run 'TestReconcileEndsStaleReplicaCall|TestDeleteFederatedGroupDropsGroupCalls' -count=1
```

Expected: stale replica stays active; call row survives.

- [ ] **Step 3: Reconcile replicas without an owner SFU**

In `reconcileGroupCalls`, inside the loop after loading the call:

```go
		if call.OwnerServer != "" && call.OwnerServer != s.ServerDomain() {
			if _, ok := s.store.GetChat(ctx, call.ChatID); !ok {
				if err := s.store.DeleteFederatedGroupCall(ctx, call.ID); err != nil {
					log().Warn("stale group call replica could not be deleted", "call", call.ID, "err", err)
				}
				continue
			}
			if now.Sub(call.StartedAt) > maxGroupCallDuration {
				if ended, ok := s.store.EndGroupCall(ctx, call.ID, "replica_stale", now); ok {
					s.broadcastGroupCall(ctx, ended.ChatID, eventGroupCallEnded, groupCallView(ended))
				}
			}
			continue
		}
```

- [ ] **Step 4: Delete replicas with the chat**

Add to `backend/store/group_calls.go`:

```go
// DeleteGroupCallsByChat drops every replica row of a deleted chat.
func (s *Store) DeleteGroupCallsByChat(ctx context.Context, chatID string) error {
	return s.db.WithContext(ctx).Where("chat_id = ?", chatID).Delete(&model.GroupCall{}).Error
}
```

In `DeleteFederatedGroup` before `s.store.DeleteChat`:

```go
	if err := s.store.DeleteGroupCallsByChat(ctx, chat.ID); err != nil {
		return err
	}
```

- [ ] **Step 5: Run the tests**

```bash
cd backend && go test ./service/ -run 'TestReconcileEndsStaleReplicaCall|TestDeleteFederatedGroupDropsGroupCalls' -count=1
```

Expected: PASS.

- [ ] **Step 6: Commit (only with explicit user permission)**

```bash
git add backend/service/group_calls_webhook.go backend/service/group_calls_webhook_test.go \
  backend/service/federation.go backend/service/federation_test.go backend/store/group_calls.go
git commit -m "feat(calls): clean up stale federated group-call replicas"
```

---

### Task 8: Frontend types and availability

**Files:**
- Modify: `frontend/src/types/api.ts:126-155`, `:59-82`
- Add: `frontend/src/calls/groupCallAvailability.ts`
- Test: `frontend/src/calls/groupCallAvailability.test.ts`
- Modify: `frontend/src/pages/ChatPage.tsx:94-180`, `:327-340`, `:840-855`
- Modify: `frontend/src/components/call/CallSurfaces.tsx:130-150`

- [ ] **Step 1: Write the failing test**

Create `frontend/src/calls/groupCallAvailability.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import type { Chat } from "../types/api.ts";
import { groupCallAvailability } from "./groupCallAvailability.ts";

function makeChat(overrides: Partial<Chat> = {}): Chat {
	return {
		id: "c1",
		type: "group",
		name: "team",
		ownerId: "alice:local",
		members: [{ id: "alice:local", nick: "Alice" }],
		createdAt: "2026-01-01T00:00:00Z",
		...overrides,
	};
}

describe("groupCallAvailability", () => {
	it("requires local LiveKit for a local group", () => {
		expect(groupCallAvailability(makeChat(), false).available).toBe(false);
		expect(groupCallAvailability(makeChat(), true).available).toBe(true);
	});

	it("allows a federated group without local LiveKit", () => {
		const chat = makeChat({ hostedRemotely: true });
		expect(groupCallAvailability(chat, false).available).toBe(true);
	});

	it("rejects a group with a bot", () => {
		const chat = makeChat({
			hostedRemotely: true,
			members: [
				{ id: "alice:local", nick: "Alice" },
				{ id: "bot:local", nick: "Bot", isBot: true },
			],
		});
		expect(groupCallAvailability(chat, true).available).toBe(false);
	});
});
```

- [ ] **Step 2: Run the test to verify it fails**

```bash
cd frontend && npx vitest run src/calls/groupCallAvailability.test.ts
```

Expected: `Failed to resolve import "./groupCallAvailability.ts"`.

- [ ] **Step 3: Add the types and helper**

In `frontend/src/types/api.ts`:

```ts
export interface GroupCall {
	id: string;
	chatId: string;
	room: string;
	status: "active" | "ended";
	startedBy: string;
	startedAt: string;
	endedAt?: string;
	endReason?: string;
	participantCount: number;
	peakParticipants: number;
	rekeyBy?: string;
	participantIds?: string[];
}
```

Add one field to the existing `Chat` interface after `activeGroupCall`:

```ts
	// hostedRemotely marks a replica chat; my server is not its owner.
	hostedRemotely?: boolean;
```

Create `frontend/src/calls/groupCallAvailability.ts`:

```ts
import type { Chat } from "../types/api.ts";

// groupCallAvailability mirrors the server rule: a local group needs the
// local SFU, a federated group is hosted by its owner and only needs the
// proxy. Bots never participate.
export function groupCallAvailability(
	chat: Chat | undefined,
	livekitEnabled: boolean,
): { available: boolean; active: boolean } {
	if (chat === undefined) return { available: false, active: false };

	const hasBot = chat.members.some((member) => member.isBot === true);

	return {
		available: !hasBot && (chat.hostedRemotely === true || livekitEnabled),
		active: chat.activeGroupCall?.status === "active",
	};
}
```

- [ ] **Step 4: Wire the helper into ChatPage**

Remove the old `groupCallAvailability` function and import the helper:

```ts
import { groupCallAvailability } from "../calls/groupCallAvailability.ts";
```

In `HeaderCallButton`, remove the `enabled` prop and compute:

```ts
	const { available, active } = groupCallAvailability(
		s.activeChat,
		s.config?.livekitEnabled === true,
	);
	const disabled = !supported || !available || s.groupCall === undefined;
	const label = !supported
		? t("call.error.e2eeUnsupported")
		: available
			? t("call.join")
			: t("call.error.livekitDown");
```

Remove `enabled` from `HeaderCallButton` props and from the `HeaderCallButton` call in `ChatHeaderSlot`. Remove `groupCallsEnabled` from `ChatHeaderSlot` props and from its call site in `ActiveChatView` if it is no longer used there.

In `ActiveChatView`, pass the chat-level rule to the banner:

```tsx
<GroupCallBanner
	state={s.groupCall}
	activeCall={s.activeChat.activeGroupCall}
	onRestore={onRestoreGroupCall}
	supported={groupCallsSupported}
	enabled={groupCallsEnabled || s.activeChat.hostedRemotely === true}
	onJoin={onRequestGroupJoin}
/>
```

In `CallSurfaces.tsx`, the global banner belongs to an already joined call:

```tsx
<GroupCallBanner
	state={groupCall}
	activeCall={undefined}
	supported={groupCallsSupported}
	enabled={groupCallsEnabled || groupCall.phase === "active" || groupCall.phase === "joining"}
	onRestore={() => { /* existing body */ }}
/>
```

- [ ] **Step 5: Run the test**

```bash
cd frontend && npx vitest run src/calls/groupCallAvailability.test.ts
```

Expected: PASS.

- [ ] **Step 6: Run typecheck**

```bash
cd frontend && npx tsc --noEmit
```

Expected: PASS.

- [ ] **Step 7: Commit (only with explicit user permission)**

```bash
git add frontend/src/types/api.ts frontend/src/calls/groupCallAvailability.ts \
  frontend/src/calls/groupCallAvailability.test.ts frontend/src/pages/ChatPage.tsx \
  frontend/src/components/call/CallSurfaces.tsx
git commit -m "feat(calls): allow federated groups without a local SFU"
```

---

### Task 9: Frontend errors, notification name and locales

**Files:**
- Modify: `frontend/src/calls/groupCallSession.ts:12-35`
- Test: `frontend/src/calls/groupCallSession.test.ts`
- Modify: `frontend/src/hooks/useSseEvents.ts:127-186`
- Modify: `frontend/src/hooks/useSseEvents.test.ts:650-730`
- Modify: `frontend/src/locales/ru.json:197-222`
- Modify: `frontend/src/locales/en.json:195-220`

- [ ] **Step 1: Write the failing tests**

Create `frontend/src/calls/groupCallSession.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { errorCode } from "./groupCallSession.ts";

describe("errorCode", () => {
	it("maps the federated-only failures", () => {
		expect(errorCode({ code: "group-call-not-federated" })).toBe("notFederated");
		expect(errorCode({ code: "group-call-has-bot" })).toBe("botMember");
	});

	it("keeps the existing join failures", () => {
		expect(errorCode({ code: "group-call-unavailable" })).toBe("livekitDown");
		expect(errorCode({ code: "group-call-full" })).toBe("full");
		expect(errorCode({ code: "busy-caller" })).toBe("selfBusy");
	});
});
```

Add to `frontend/src/hooks/useSseEvents.test.ts` in `describe("group call events")`:

```ts
	it("uses startedByName in the in-app notice", async () => {
		const show = vi.spyOn(notifications, "show");
		await seedCard();
		renderHook(() => useSseEvents(baseParams()));
		const h = handler();

		await h("group_call_started", {
			call: call("active"),
			cardMessageId: "card",
			startedByName: "Bob Remote",
		});

		expect(show).toHaveBeenCalledWith(
			expect.objectContaining({
				message: expect.stringContaining("Bob Remote"),
			}),
		);
	});
```

- [ ] **Step 2: Run the tests to verify they fail**

```bash
cd frontend && npx vitest run src/calls/groupCallSession.test.ts src/hooks/useSseEvents.test.ts
```

Expected: `notFederated`/`botMember` are missing; the notice contains the member nick instead of `Bob Remote`.

- [ ] **Step 3: Map the new codes**

In `frontend/src/calls/groupCallSession.ts`:

```ts
		if (code === "group-call-not-federated") return "notFederated";
		if (code === "group-call-has-bot") return "botMember";
```

Remove the `group-call-not-local` branch.

- [ ] **Step 4: Prefer the server-provided starter name**

In `frontend/src/hooks/useSseEvents.ts` add above `applyGroupCallEvent`:

```ts
function startedByName(data: unknown): string | undefined {
	const value = (data as { startedByName?: unknown }).startedByName;
	return typeof value === "string" && value !== "" ? value : undefined;
}
```

In the notice block:

```ts
		const starter =
			startedByName(data) ??
			chat.members.find((member) => member.id === call.startedBy)?.nick ??
			call.startedBy;
```

- [ ] **Step 5: Add the locale strings**

In both locale files replace the old `call.groupLocalOnly`/`call.error.notLocal`
keys with:

```json
"call.error.notFederated": "Владелец группы не поддерживает федеративные звонки",
"call.error.botMember": "В группе с ботом звонки недоступны",
```

English:

```json
"call.error.notFederated": "The chat owner does not support federated calls",
"call.error.botMember": "Calls are unavailable in a chat with a bot",
```

- [ ] **Step 6: Run the tests**

```bash
cd frontend && npx vitest run src/calls/groupCallSession.test.ts src/hooks/useSseEvents.test.ts
```

Expected: PASS.

- [ ] **Step 7: Commit (only with explicit user permission)**

```bash
git add frontend/src/calls/groupCallSession.ts frontend/src/calls/groupCallSession.test.ts \
  frontend/src/hooks/useSseEvents.ts frontend/src/hooks/useSseEvents.test.ts \
  frontend/src/locales/ru.json frontend/src/locales/en.json
git commit -m "feat(calls): show federated group-call failures and starter names"
```

---

### Task 10: Documentation, wiki and final checks

**Files:**
- Modify: `docs/wiki/wiki/pages/mod-group-calls.md`
- Modify: `docs/wiki/wiki/pages/api-federation-protocol.md`
- Modify: `docs/wiki/wiki/pages/flow-call-setup.md`
- Modify: `docs/wiki/wiki/pages/mod-call-registry.md`
- Modify: `docs/SESSION-STATE.md`
- Modify: `README.md` (deployment note)

- [ ] **Step 1: Update the wiki pages**

Use the `wiki-update` skill, then make these content changes:

`mod-group-calls.md`:

- Scope: replace «только локальные группы» with «владелец чата хостит комнату;
  участники с других серверов входят через свой сервер».
- Lifecycle: join remote path, replica row, lazy read, owner JWT.
- Events: owner fan-out, member relay, started card, stale started → updated.
- Keys: proxy GET/PUT and key-event relay; no replica key storage.
- Busy: `userInGroupCall` checks replica `ParticipantIDs`.
- Configuration: owner needs LiveKit; member may not; protocol v3.
- Risks: owner unreachable means no call; avatar initials; no SFU cascade.

`api-federation-protocol.md`:

- Protocol v3.
- New routes table: join, read, events, key-event, get/put key.
- Identity/peer rules for each route.
- Note that old v2 peers are refused.

`flow-call-setup.md`:

- Add a federated group scenario: client → home server → owner join, owner JWT,
  events relay, key proxy, catch-up.

`mod-call-registry.md`:

- 1-1 shadows stay; group calls use persisted replicas; mutual exclusion works
  through `ParticipantIDs`.

- [ ] **Step 2: Update SESSION-STATE**

Add a section «Федеративные групповые звонки» with:
- decisions (owner-hosted, DB replica, protocol v3);
- changed files;
- checks;
- remaining manual multi-server stand.

- [ ] **Step 3: Add the deployment note**

In `README.md` near LiveKit/federation:

```markdown
Федеративные групповые звонки хостит сервер-владелец чата. Ему нужен
включённый LiveKit с публичным WSS-адресом; серверам участников LiveKit не
обязателен, но обе стороны должны говорить federation protocol v3.
```

- [ ] **Step 4: Generate the wiki index**

```bash
python3 docs/wiki/bin/generate-index.py
```

Expected: `wrote .../docs/wiki/wiki/index.md (34 pages)` (or the new count).

- [ ] **Step 5: Run the full checks**

```bash
make lint
make test
make frontend:e2e
cd frontend && npx tsc --noEmit
```

Expected: all green; frontend e2e `15 passed`.

- [ ] **Step 6: Commit (only with explicit user permission)**

```bash
git add README.md docs/SESSION-STATE.md docs/wiki/wiki/pages/mod-group-calls.md \
  docs/wiki/wiki/pages/api-federation-protocol.md docs/wiki/wiki/pages/flow-call-setup.md \
  docs/wiki/wiki/pages/mod-call-registry.md docs/wiki/wiki/index.md
git commit -m "docs(calls): document federated group calls"
```

---

## Manual verification (not an agent task)

- [ ] `[manual]` Поднять два сервера с федерацией, LiveKit включить только у
  владельца группы.
- [ ] `[manual]` Пользователь сервера B начинает звонок в группе сервера A;
  пользователь A присоединяется; оба видят и слышат друг друга, E2EE badge
  горит.
- [ ] `[manual]` Закрыть вкладку A: badge у B обновляется, комната завершается.
- [ ] `[manual]` Перезапустить сервер B во время звонка: после catch-up (≤ 30 с)
  плашка и badge восстанавливаются.
- [ ] `[manual]` Проверить busy: пользователь в федеративной группе получает
  отказ на прямой звонок.
- [ ] `[manual]` Проверить, что сервер без LiveKit может войти в чужой звонок,
  а попытка начать звонок в локальной группе без LiveKit даёт `livekitDown`.

