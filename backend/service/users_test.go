package service

import (
	"context"
	"errors"
	"strconv"
	"strings"
	"testing"

	"fast_chat/model"
)

// A profile rename must reach the account itself and everyone sharing a chat
// with it, once per recipient, and must leave the username and id untouched.
func TestUpdateDisplayNameNotifiesSharedChats(t *testing.T) {
	s := newTestService(t)
	recorder := &eventRecorder{}
	s.events = recorder
	ctx := context.Background()

	alice, _ := newAdminUser(t, s, "alice")
	bob, _ := newAdminUser(t, s, "bob")
	stranger, _ := newAdminUser(t, s, "carol")

	if _, err := s.CreatePrivateChat(ctx, alice.ID, bob.ID, false); err != nil {
		t.Fatal(err)
	}

	updated, err := s.UpdateDisplayName(ctx, alice.ID, "  Alice Cooper  ")
	if err != nil {
		t.Fatal(err)
	}
	if updated.ID != alice.ID || updated.Username != "alice" {
		t.Fatalf("identity changed: %+v", updated)
	}
	if updated.DisplayName != "Alice Cooper" || updated.Nick != "Alice Cooper" {
		t.Fatalf("display name = %+v, want trimmed", updated)
	}

	stored, ok := s.repos.Users.GetUserByID(ctx, alice.ID)
	if !ok || stored.Username != "alice" || stored.DisplayName != "Alice Cooper" {
		t.Fatalf("stored user = %+v", stored)
	}

	recipients := map[string]int{}
	for _, event := range recorder.all() {
		if event.Event.Event != eventUserUpdated {
			continue
		}
		public, ok := event.Event.Data.(model.PublicUser)
		if !ok {
			t.Fatalf("event payload = %T", event.Event.Data)
		}
		if public.DisplayName != "Alice Cooper" || public.Username != "alice" {
			t.Fatalf("payload = %+v", public)
		}
		recipients[event.UserID]++
	}
	if recipients[alice.ID] != 1 || recipients[bob.ID] != 1 {
		t.Fatalf("recipients = %+v, want exactly alice and bob", recipients)
	}
	if recipients[stranger.ID] != 0 {
		t.Fatalf("event leaked to a stranger: %+v", recipients)
	}
}

func TestUpdateDisplayNameValidation(t *testing.T) {
	s := newTestService(t)
	ctx := context.Background()
	alice, _ := newAdminUser(t, s, "alice")

	for _, name := range []string{
		"",
		"   ",
		strings.Repeat("я", MaxDisplayNameRunes+1),
		// Control characters could inject a fake system line into the author
		// label or break the bubble layout.
		"Alice\n\nYou were removed from the group",
		"Alice\ttab",
		"Alice\x7f",
		// Bidi overrides reorder the surrounding text.
		"Alice\u202e",
		"Alice\u2066text\u2069",
	} {
		if _, err := s.UpdateDisplayName(ctx, alice.ID, name); !errors.Is(err, ErrDisplayNameInvalid) {
			t.Fatalf("UpdateDisplayName(%q) err = %v, want ErrDisplayNameInvalid", name, err)
		}
	}

	// The limit is counted in runes, not bytes: 64 Cyrillic characters are
	// 128 bytes and must still be accepted.
	exact := strings.Repeat("я", MaxDisplayNameRunes)
	if _, err := s.UpdateDisplayName(ctx, alice.ID, exact); err != nil {
		t.Fatalf("64-rune name rejected: %v", err)
	}
}

// A rename to the value already stored is a no-op: no write, no user_updated
// fan-out. The bot path does the same because a bot re-sends its name on every
// connection.
func TestDisplayNameRewriteIsANoop(t *testing.T) {
	s := newTestService(t)
	recorder := &eventRecorder{}
	s.events = recorder
	ctx := context.Background()

	alice, _ := newAdminUser(t, s, "alice")
	bob, _ := newAdminUser(t, s, "bob")
	if _, err := s.CreatePrivateChat(ctx, alice.ID, bob.ID, false); err != nil {
		t.Fatal(err)
	}
	if _, err := s.UpdateDisplayName(ctx, alice.ID, "Alice Cooper"); err != nil {
		t.Fatal(err)
	}

	sent := len(recorder.all())
	updated, err := s.UpdateDisplayName(ctx, alice.ID, "  Alice Cooper ")
	if err != nil {
		t.Fatal(err)
	}
	if updated.DisplayName != "Alice Cooper" {
		t.Fatalf("returned profile = %+v", updated)
	}
	if got := len(recorder.all()); got != sent {
		t.Fatalf("a no-op rename emitted %d extra events", got-sent)
	}

	owner, _ := newAdminUser(t, s, "carol")
	created, err := s.CreateBot(ctx, owner.ID, "quiet_bot", "Quiet")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.OpenBotChat(ctx, owner.ID, "quiet_bot"); err != nil {
		t.Fatal(err)
	}
	if err := s.SetBotDisplayName(ctx, created.User.ID, "Quiet"); err != nil {
		t.Fatal(err)
	}
	for _, event := range recorder.all()[sent:] {
		if event.Event.Event == eventUserUpdated && event.Event.Data.(model.PublicUser).ID == created.User.ID {
			t.Fatalf("a no-op bot rename emitted user_updated: %+v", event)
		}
	}
}

// The user_updated payload carries live presence, not the stored false that
// every row has.
func TestUserUpdatedCarriesPresence(t *testing.T) {
	s := newTestService(t)
	recorder := &eventRecorder{}
	s.events = recorder
	ctx := context.Background()

	alice, _ := newAdminUser(t, s, "alice")
	s.repos.Presence.SetPresence(alice.ID, true)

	if _, err := s.UpdateDisplayName(ctx, alice.ID, "Online Alice"); err != nil {
		t.Fatal(err)
	}

	for _, event := range recorder.all() {
		if event.Event.Event != eventUserUpdated {
			continue
		}
		public, ok := event.Event.Data.(model.PublicUser)
		if !ok || !public.Online {
			t.Fatalf("user_updated presence = %+v", event.Event.Data)
		}

		return
	}
	t.Fatal("no user_updated event")
}

func TestSetBotDisplayName(t *testing.T) {
	s := newTestService(t)
	recorder := &eventRecorder{}
	s.events = recorder
	ctx := context.Background()

	owner, _ := newAdminUser(t, s, "alice")
	created, err := s.CreateBot(ctx, owner.ID, "rename_bot", "")
	if err != nil {
		t.Fatal(err)
	}
	if created.User.DisplayName != "rename_bot" {
		t.Fatalf("initial display name = %q", created.User.DisplayName)
	}
	if _, err := s.OpenBotChat(ctx, owner.ID, "rename_bot"); err != nil {
		t.Fatal(err)
	}

	if err := s.SetBotDisplayName(ctx, created.User.ID, "  Weather  "); err != nil {
		t.Fatal(err)
	}

	user, ok := s.repos.Users.GetUserByID(ctx, created.User.ID)
	if !ok || user.DisplayName != "Weather" || user.Username != "rename_bot" {
		t.Fatalf("bot user = %+v", user)
	}

	notified := map[string]bool{}
	for _, event := range recorder.all() {
		if event.Event.Event == eventUserUpdated {
			notified[event.UserID] = true
		}
	}
	if !notified[owner.ID] || !notified[created.User.ID] {
		t.Fatalf("user_updated recipients = %+v", notified)
	}

	// A human account is not a bot, even if the call is reached directly.
	if err := s.SetBotDisplayName(ctx, owner.ID, "Hacker"); !errors.Is(err, ErrBotIdentityRequired) {
		t.Fatalf("human account err = %v, want ErrBotIdentityRequired", err)
	}

	for _, name := range []string{"", strings.Repeat("b", MaxDisplayNameRunes+1)} {
		if err := s.SetBotDisplayName(ctx, created.User.ID, name); !errors.Is(err, ErrBotDisplayNameInvalid) {
			t.Fatalf("SetBotDisplayName(%q) err = %v, want ErrBotDisplayNameInvalid", name, err)
		}
	}
}

// Soft delete hides the bot everywhere but keeps its chats and history, and
// only the owner may do it.
func TestDeleteOwnedBotKeepsChatsAndHistory(t *testing.T) {
	s := newTestService(t)
	ctx := context.Background()

	owner, _ := newAdminUser(t, s, "alice")
	stranger, _ := newAdminUser(t, s, "bob")

	created, err := s.CreateBot(ctx, owner.ID, "gone_bot", "Gone")
	if err != nil {
		t.Fatal(err)
	}
	view, err := s.OpenBotChat(ctx, owner.ID, "gone_bot")
	if err != nil {
		t.Fatal(err)
	}
	msg, err := s.SendBotMessage(ctx, created.User.ID, view.ID, "still here", nil)
	if err != nil {
		t.Fatal(err)
	}

	if err := s.DeleteOwnedBot(ctx, stranger.ID, "gone_bot"); !errors.Is(err, ErrBotNotActive) {
		t.Fatalf("stranger delete err = %v, want ErrBotNotActive", err)
	}
	if _, ok := s.repos.Bots.GetBot(ctx, created.User.ID); !ok {
		t.Fatal("the failed delete removed the bot")
	}

	if err := s.DeleteOwnedBot(ctx, owner.ID, "gone_bot"); err != nil {
		t.Fatal(err)
	}

	if _, ok := s.repos.Bots.GetBot(ctx, created.User.ID); ok {
		t.Fatal("the deleted bot still resolves")
	}
	if bots, err := s.repos.Bots.ListBotsByOwner(ctx, owner.ID); err != nil || len(bots) != 0 {
		t.Fatalf("owned bots after delete = %+v err=%v", bots, err)
	}
	if found := s.repos.Users.SearchUsers(ctx, "gone_bot", owner.ID); len(found) != 0 {
		t.Fatalf("deleted bot is searchable: %+v", found)
	}
	if _, _, ok := s.GetBotByToken(ctx, created.Token); ok {
		t.Fatal("the deleted bot still authenticates")
	}
	if _, err := s.OpenBotChat(ctx, owner.ID, "gone_bot"); err == nil {
		t.Fatal("a deleted bot chat can be opened")
	}

	// The conversation survives: the bot is still the author and the member
	// list is unchanged.
	chat, ok := s.repos.Chats.GetChat(ctx, view.ID)
	if !ok || !IsMember(chat, created.User.ID) {
		t.Fatalf("chat after delete = %+v ok=%v", chat, ok)
	}
	stored, err := s.repos.Messages.GetMessage(ctx, view.ID, msg.ID)
	if err != nil || stored.Text != "still here" {
		t.Fatalf("message after delete = %+v err=%v", stored, err)
	}

	// The username stays taken on purpose: the users row is what keeps the
	// history readable, so a deleted name cannot be recycled. The quota slot
	// stays taken too — deleting a bot must not become a way to rotate
	// globally unique names without limit.
	if s.repos.Bots.CountBotsByOwner(ctx, owner.ID) != 1 {
		t.Fatal("the deleted bot stopped counting against the quota")
	}
	if _, err := s.CreateBot(ctx, owner.ID, "gone_bot", ""); !errors.Is(err, ErrBotUsernameTaken) {
		t.Fatalf("recreating a retired username err = %v, want ErrBotUsernameTaken", err)
	}
}

// Deleting a bot frees its chats but not its quota slot: the name is burned
// for the history, so the slot must be burned with it.
func TestBotQuotaCountsDeletedBots(t *testing.T) {
	s := newTestService(t)
	ctx := context.Background()
	owner, _ := newAdminUser(t, s, "alice")

	for i := range MaxBotsPerOwner {
		username := "quota_" + strconv.Itoa(i) + "_bot"
		if _, err := s.CreateBot(ctx, owner.ID, username, ""); err != nil {
			t.Fatalf("CreateBot #%d: %v", i, err)
		}
	}

	if err := s.DeleteOwnedBot(ctx, owner.ID, "quota_0_bot"); err != nil {
		t.Fatal(err)
	}
	if _, err := s.CreateBot(ctx, owner.ID, "quota_more_bot", ""); !errors.Is(err, ErrBotQuotaExceeded) {
		t.Fatalf("err = %v, want ErrBotQuotaExceeded after a delete", err)
	}
}

// An owner deletion must leave a trace: the admin bot list hides the row, and
// the messages and the users row stay.
func TestDeleteOwnedBotWritesAudit(t *testing.T) {
	s := newTestService(t)
	ctx := context.Background()
	owner, _ := newAdminUser(t, s, "alice")

	created, err := s.CreateBot(ctx, owner.ID, "audit_bot", "")
	if err != nil {
		t.Fatal(err)
	}
	if err := s.DeleteOwnedBot(ctx, owner.ID, "audit_bot"); err != nil {
		t.Fatal(err)
	}

	entries, err := s.repos.Admin.AdminListAudit(ctx, 10)
	if err != nil {
		t.Fatal(err)
	}
	found := false
	for _, entry := range entries {
		if entry.Action == "bot.deleted" && entry.ActorID == owner.ID && entry.TargetID == created.User.ID {
			found = true
		}
	}
	if !found {
		t.Fatalf("no bot.deleted audit entry in %+v", entries)
	}
}

func TestDeleteOwnedBotRefusesTheRootBot(t *testing.T) {
	s := newTestService(t)
	ctx := context.Background()
	owner, _ := newAdminUser(t, s, "alice")

	root, _, err := s.EnsureMasterBot(ctx)
	if err != nil {
		t.Fatal(err)
	}

	if err := s.DeleteOwnedBot(ctx, owner.ID, MasterBotUsername); !errors.Is(err, ErrBotNotActive) {
		t.Fatalf("err = %v, want ErrBotNotActive", err)
	}
	if _, ok := s.repos.Bots.GetBot(ctx, root.UserID); !ok {
		t.Fatal("the root bot was deleted")
	}
}
