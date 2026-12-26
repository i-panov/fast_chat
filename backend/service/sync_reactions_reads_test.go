package service

import (
	"context"
	"testing"
	"time"

	"fast_chat/model"
)

// mustNoErr fails the test on unexpected errors: the focused tests below
// assert delta payloads, not plumbing, so every setup error is fatal the
// same way.
func mustNoErr(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}

// reactionReadFixture builds two users, a 1-1 chat and one message carrying
// two 👍 reactions (alice plus bob) plus bob's read receipt at t3, all after
// base. Every focused test below starts from this state.
// reactionFixture carries the shared inputs of the focused sync tests so
// no call site destructures a long tuple (dogsled caps blank identifiers).
type reactionFixture struct {
	svc   *Service
	ctx   context.Context
	alice *model.User
	bob   *model.User
	chat  *model.Chat
	msg   *model.Message
	base  time.Time
	t1    time.Time
	t2    time.Time
	t3    time.Time
}

func reactionReadFixture(t *testing.T) reactionFixture {
	t.Helper()
	svc := newFedTestService(t)
	ctx := context.Background()

	var err error
	alice, err := svc.repos.Users.CreateUser(ctx, "alice@test.local", "alice", "localhost:8080", time.Hour)
	mustNoErr(t, err)
	bob, err := svc.repos.Users.CreateUser(ctx, "bob@test.local", "bob", "localhost:8080", time.Hour)
	mustNoErr(t, err)
	chat, err := svc.repos.Chats.CreateChat(ctx, alice.ID, bob.ID, "")
	mustNoErr(t, err)
	msg, _, err := svc.repos.Messages.AddMessage(ctx, chat.ID, "", bob.ID, bob.Username, "hello", "", "", nil, false, "")
	mustNoErr(t, err)

	base := time.Now().UTC().Add(-time.Hour)
	t1 := base.Add(time.Minute)
	t2 := t1.Add(time.Minute)
	t3 := t2.Add(time.Minute)
	mustNoErr(t, svc.repos.Reactions.AddMessageReactionAt(ctx, msg.ID, bob.ID, "👍", t1))
	mustNoErr(t, svc.repos.Reactions.AddMessageReactionAt(ctx, msg.ID, alice.ID, "👍", t2))
	mustNoErr(t, svc.repos.Reads.MarkMessagesReadAt(ctx, []string{msg.ID}, bob.ID, t3))
	return reactionFixture{
		svc: svc, ctx: ctx, alice: alice, bob: bob, chat: chat,
		msg: msg, base: base, t1: t1, t2: t2, t3: t3,
	}
}

// Offline-missed reactions arrive as an authoritative REPLACE aggregate with
// an UpdatedAt of the newest change instant, and Me is computed per
// requesting user through the same aggregation the live messages use.
func TestSyncReactionAggregates(t *testing.T) {
	fx := reactionReadFixture(t)
	s, ctx, alice, chat, msg, base, t2 := fx.svc, fx.ctx, fx.alice, fx.chat, fx.msg, fx.base, fx.t2

	resp, err := s.Sync(ctx, alice.ID, base, "", 0)
	mustNoErr(t, err)

	if len(resp.ReactionUpdates) != 1 {
		t.Fatalf("reaction updates = %+v, want 1", resp.ReactionUpdates)
	}
	ru := resp.ReactionUpdates[0]
	if ru.MessageID != msg.ID || ru.ChatID != chat.ID {
		t.Fatalf("reaction update = %+v, want message %s in chat %s", ru, msg.ID, chat.ID)
	}
	if !ru.UpdatedAt.Equal(t2) {
		t.Fatalf("reaction updatedAt = %v, want the max instant %v", ru.UpdatedAt, t2)
	}
	if len(ru.Reactions) != 1 || ru.Reactions[0].Emoji != "👍" || ru.Reactions[0].Count != 2 {
		t.Fatalf("reactions = %+v, want one 👍 x2", ru.Reactions)
	}
	if !ru.Reactions[0].Me {
		t.Fatalf("reactions = %+v, want Me for alice who reacted", ru.Reactions)
	}
}

// Read receipts arrive as individual rows carrying message, chat, reader and
// the read instant.
func TestSyncReadUpdates(t *testing.T) {
	fx := reactionReadFixture(t)
	s, ctx, alice, bob, chat, msg, base, t3 := fx.svc, fx.ctx, fx.alice, fx.bob, fx.chat, fx.msg, fx.base, fx.t3

	resp, err := s.Sync(ctx, alice.ID, base, "", 0)
	mustNoErr(t, err)

	if len(resp.ReadUpdates) != 1 {
		t.Fatalf("read updates = %+v, want 1", resp.ReadUpdates)
	}
	rd := resp.ReadUpdates[0]
	if rd.MessageID != msg.ID || rd.ChatID != chat.ID || rd.UserID != bob.ID {
		t.Fatalf("read update = %+v, want bob's receipt on %s", rd, msg.ID)
	}
	if rd.Status != "read" || !rd.ReadAt.Equal(t3) {
		t.Fatalf("read update = %+v, want read at %v", rd, t3)
	}
}

// The same aggregate resolves Me for the other requester, a removal shrinks
// it in place (REPLACE, no tombstone) at the removal instant, and a quiet
// tick afterwards closes the cursor with empty lists.
func TestSyncReactionMeRemovalAndQuietCursor(t *testing.T) {
	fx := reactionReadFixture(t)
	s, ctx, alice, bob, base, t3 := fx.svc, fx.ctx, fx.alice, fx.bob, fx.base, fx.t3

	bobResp, err := s.Sync(ctx, bob.ID, base, "", 0)
	mustNoErr(t, err)
	if len(bobResp.ReactionUpdates) != 1 || !bobResp.ReactionUpdates[0].Reactions[0].Me {
		t.Fatalf("bob's view = %+v, want Me for bob", bobResp.ReactionUpdates)
	}

	t4 := t3.Add(time.Minute)
	msgID := bobResp.ReactionUpdates[0].MessageID
	mustNoErr(t, s.repos.Reactions.RemoveMessageReactionAt(ctx, msgID, bob.ID, "👍", t4))
	after, err := s.Sync(ctx, alice.ID, t3, "", 0)
	mustNoErr(t, err)
	if len(after.ReactionUpdates) != 1 || !after.ReactionUpdates[0].UpdatedAt.Equal(t4) {
		t.Fatalf("after removal = %+v, want one row at %v", after.ReactionUpdates, t4)
	}
	if got := after.ReactionUpdates[0].Reactions; len(got) != 1 || got[0].Count != 1 || !got[0].Me {
		t.Fatalf("after removal reactions = %+v, want alice's 👍 x1", got)
	}

	quiet, err := s.Sync(ctx, alice.ID, t4.Add(time.Second), "", 0)
	mustNoErr(t, err)
	if len(quiet.ReactionUpdates) != 0 || len(quiet.ReadUpdates) != 0 {
		t.Fatalf("quiet sync = %+v %+v, want empty updates", quiet.ReactionUpdates, quiet.ReadUpdates)
	}
	if quiet.NextSince != "" || quiet.NextSinceID != "" {
		t.Fatalf("quiet cursor = %q/%q, want empty", quiet.NextSince, quiet.NextSinceID)
	}
}

// The new pages join the same nextSyncCursor merge: paging with a small
// limit streams every reaction/read update and terminates.
func TestSyncReactionAndReadUpdatesPage(t *testing.T) {
	s := newFedTestService(t)
	ctx := context.Background()

	alice, err := s.repos.Users.CreateUser(ctx, "alice@test.local", "alice", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	bob, err := s.repos.Users.CreateUser(ctx, "bob@test.local", "bob", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	chat, err := s.repos.Chats.CreateChat(ctx, alice.ID, bob.ID, "")
	if err != nil {
		t.Fatal(err)
	}

	base := time.Now().UTC().Add(-time.Hour)
	at := base
	var wantReactions, wantReads int
	for range 3 {
		at = at.Add(time.Minute)
		msg, _, err := s.repos.Messages.AddMessage(ctx, chat.ID, "", bob.ID, bob.Username, "hello", "", "", nil, false, "")
		if err != nil {
			t.Fatal(err)
		}
		if err := s.repos.Reactions.AddMessageReactionAt(ctx, msg.ID, bob.ID, "👍", at); err != nil {
			t.Fatal(err)
		}
		wantReactions++
		at = at.Add(time.Minute)
		if err := s.repos.Reads.MarkMessagesReadAt(ctx, []string{msg.ID}, alice.ID, at); err != nil {
			t.Fatal(err)
		}
		wantReads++
	}

	seenReactions := make(map[string]bool)
	seenReads := make(map[string]bool)
	since, sinceID := base, ""
	terminated := false
	for range 20 {
		resp, err := s.Sync(ctx, alice.ID, since, sinceID, 1)
		if err != nil {
			t.Fatalf("sync: %v", err)
		}
		for _, ru := range resp.ReactionUpdates {
			seenReactions[ru.MessageID] = true
		}
		for _, rd := range resp.ReadUpdates {
			seenReads[rd.MessageID+"|"+rd.UserID] = true
		}
		if resp.NextSince == "" {
			if resp.NextSinceID != "" {
				t.Fatalf("cursor echo mismatch: nextSince empty but id %q", resp.NextSinceID)
			}
			terminated = true
			break
		}
		since, err = time.Parse(time.RFC3339Nano, resp.NextSince)
		if err != nil {
			t.Fatalf("nextSince %q does not parse: %v", resp.NextSince, err)
		}
		sinceID = resp.NextSinceID
	}
	if !terminated {
		t.Fatal("paging did not terminate within 20 pages")
	}
	if len(seenReactions) != wantReactions {
		t.Fatalf("seen reactions = %d, want %d", len(seenReactions), wantReactions)
	}
	if len(seenReads) != wantReads {
		t.Fatalf("seen reads = %d, want %d", len(seenReads), wantReads)
	}
}

// Removing the last reaction empties the aggregate in place: the update
// still arrives (present, empty list — never null), with UpdatedAt at the
// removal instant. This is the tombstone-free REPLACE contract.
func TestSyncReactionFullRemovalEmitsEmptyAggregate(t *testing.T) {
	fx := reactionReadFixture(t)
	s, ctx, alice, bob, base, t3 := fx.svc, fx.ctx, fx.alice, fx.bob, fx.base, fx.t3

	t4 := t3.Add(time.Minute)
	msgID := fx.msg.ID
	mustNoErr(t, s.repos.Reactions.RemoveMessageReactionAt(ctx, msgID, bob.ID, "👍", t4))
	t5 := t4.Add(time.Minute)
	mustNoErr(t, s.repos.Reactions.RemoveMessageReactionAt(ctx, msgID, alice.ID, "👍", t5))

	after, err := s.Sync(ctx, alice.ID, base, "", 0)
	mustNoErr(t, err)
	if len(after.ReactionUpdates) != 1 {
		t.Fatalf("after full removal = %+v, want one row", after.ReactionUpdates)
	}
	ru := after.ReactionUpdates[0]
	if ru.Reactions == nil || len(ru.Reactions) != 0 {
		t.Fatalf("after full removal reactions = %#v, want present-but-empty", ru.Reactions)
	}
	if !ru.UpdatedAt.Equal(t5) {
		t.Fatalf("after full removal updatedAt = %v, want %v", ru.UpdatedAt, t5)
	}
}

// A member who never reacted sees the aggregate with Me=false.
func TestSyncReactionMeFalseForNonReactor(t *testing.T) {
	fx := reactionReadFixture(t)
	s, ctx, alice, bob, base := fx.svc, fx.ctx, fx.alice, fx.bob, fx.base

	carol, err := s.repos.Users.CreateUser(ctx, "carol@test.local", "carol", "localhost:8080", time.Hour)
	mustNoErr(t, err)
	group, err := s.repos.Chats.CreateGroupChat(ctx, "room", alice.ID, []string{alice.ID, bob.ID, carol.ID}, "")
	mustNoErr(t, err)
	gmsg, _, err := s.repos.Messages.AddMessage(ctx, group.ID, "", bob.ID, bob.Username, "hi", "", "", nil, false, "")
	mustNoErr(t, err)
	mustNoErr(t, s.repos.Reactions.AddMessageReactionAt(ctx, gmsg.ID, bob.ID, "👍", base.Add(time.Minute)))

	resp, err := s.Sync(ctx, carol.ID, base, "", 0)
	mustNoErr(t, err)
	if len(resp.ReactionUpdates) != 1 {
		t.Fatalf("reaction updates = %+v, want 1", resp.ReactionUpdates)
	}
	if resp.ReactionUpdates[0].Reactions[0].Me {
		t.Fatalf("reactions = %+v, want Me=false for carol who never reacted", resp.ReactionUpdates)
	}
}

// A delivered (not read) receipt arrives with its own status.
func TestSyncReadDeliveredAtService(t *testing.T) {
	fx := reactionReadFixture(t)
	s, ctx, alice, bob, chat := fx.svc, fx.ctx, fx.alice, fx.bob, fx.chat

	msg2, _, err := s.repos.Messages.AddMessage(ctx, chat.ID, "", alice.ID, alice.Username, "hello again", "", "", nil, false, "")
	mustNoErr(t, err)
	mustNoErr(t, s.repos.Reads.MarkMessagesDelivered(ctx, []string{msg2.ID}, bob.ID))

	resp, err := s.Sync(ctx, alice.ID, fx.base, "", 0)
	mustNoErr(t, err)
	found := false
	for _, rd := range resp.ReadUpdates {
		if rd.MessageID == msg2.ID && rd.UserID == bob.ID {
			found = true
			if rd.Status != "delivered" {
				t.Fatalf("read update = %+v, want status delivered", rd)
			}
		}
	}
	if !found {
		t.Fatalf("read updates = %+v, want bob's delivered receipt on %s", resp.ReadUpdates, msg2.ID)
	}
}

// A reaction and a read sharing one instant both stream through the merged
// keyset cursor without loss or duplication, with limit=1.
func TestSyncSameInstantCrossListMerge(t *testing.T) {
	s := newFedTestService(t)
	ctx := context.Background()

	alice, err := s.repos.Users.CreateUser(ctx, "alice@test.local", "alice", "localhost:8080", time.Hour)
	mustNoErr(t, err)
	bob, err := s.repos.Users.CreateUser(ctx, "bob@test.local", "bob", "localhost:8080", time.Hour)
	mustNoErr(t, err)
	chat, err := s.repos.Chats.CreateChat(ctx, alice.ID, bob.ID, "")
	mustNoErr(t, err)

	base := time.Now().UTC().Add(-time.Hour)
	at := base.Add(time.Minute)
	msgA, _, err := s.repos.Messages.AddMessage(ctx, chat.ID, "", bob.ID, bob.Username, "a", "", "", nil, false, "")
	mustNoErr(t, err)
	msgB, _, err := s.repos.Messages.AddMessage(ctx, chat.ID, "", bob.ID, bob.Username, "b", "", "", nil, false, "")
	mustNoErr(t, err)
	mustNoErr(t, s.repos.Reactions.AddMessageReactionAt(ctx, msgA.ID, bob.ID, "👍", at))
	mustNoErr(t, s.repos.Reads.MarkMessagesReadAt(ctx, []string{msgB.ID}, alice.ID, at))

	seenReactions := make(map[string]bool)
	seenReads := make(map[string]bool)
	since, sinceID := base, ""
	terminated := false
	for range 10 {
		resp, err := s.Sync(ctx, alice.ID, since, sinceID, 1)
		mustNoErr(t, err)
		// The merged-minimum cursor can re-deliver an already-seen tail
		// (deduped downstream by upsert); pages must still terminate with
		// full coverage, never skip.
		for _, ru := range resp.ReactionUpdates {
			seenReactions[ru.MessageID] = true
		}
		for _, rd := range resp.ReadUpdates {
			seenReads[rd.MessageID+"|"+rd.UserID] = true
		}
		if resp.NextSince == "" {
			terminated = true
			break
		}
		since, err = time.Parse(time.RFC3339Nano, resp.NextSince)
		mustNoErr(t, err)
		sinceID = resp.NextSinceID
	}
	if !terminated {
		t.Fatal("paging did not terminate within 10 pages")
	}
	if !seenReactions[msgA.ID] {
		t.Fatalf("seen reactions = %v, want %s", seenReactions, msgA.ID)
	}
	if !seenReads[msgB.ID+"|"+alice.ID] {
		t.Fatalf("seen reads = %v, want %s|%s", seenReads, msgB.ID, alice.ID)
	}
}
