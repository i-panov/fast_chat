package service

import (
	"context"
	"errors"
	"sync"
	"testing"
	"time"

	"fast_chat/model"
	"fast_chat/store"
)

// channelFixture creates an owner, a channel and returns the service plus the
// owner's user id.
func channelFixture(t *testing.T, mode string) (*Service, string, string) {
	t.Helper()

	svc := newTestService(t)
	ctx := context.Background()

	owner, err := svc.repos.Users.CreateUser(ctx, "owner@example.com", "owner", "", time.Hour)
	if err != nil {
		t.Fatalf("create owner: %v", err)
	}

	chat, err := svc.repos.Chats.CreateChannel(ctx, "News", owner.ID, "", mode, "")
	if err != nil {
		t.Fatalf("create channel: %v", err)
	}

	return svc, owner.ID, chat.ID
}

func newSubscriber(t *testing.T, svc *Service, name string) string {
	t.Helper()

	user, err := svc.repos.Users.CreateUser(
		context.Background(), name+"@example.com", name, "", time.Hour,
	)
	if err != nil {
		t.Fatalf("create %s: %v", name, err)
	}

	return user.ID
}

func TestInviteJoinAddsASubscriber(t *testing.T) {
	svc, ownerID, chatID := channelFixture(t, ChannelModeServer)
	ctx := context.Background()

	invite, err := svc.CreateInvite(ctx, ownerID, chatID, nil, nil)
	if err != nil {
		t.Fatalf("create invite: %v", err)
	}

	sub := newSubscriber(t, svc, "sub")
	view, err := svc.JoinInvite(ctx, sub, invite.Token)
	if err != nil {
		t.Fatalf("join: %v", err)
	}
	if view.MyRole != store.RoleSubscriber {
		t.Fatalf("joined role = %q, want subscriber", view.MyRole)
	}

	chat, ok := svc.repos.Chats.GetChat(ctx, chatID)
	if !ok {
		t.Fatal("channel missing")
	}
	if len(chat.Members) != 2 {
		t.Fatalf("members = %d, want 2", len(chat.Members))
	}
	if chat.Roles[sub] != store.RoleSubscriber {
		t.Fatalf("stored role = %q, want subscriber", chat.Roles[sub])
	}
	// Joining is a membership change, not a chat creation: the subscriber's
	// list must contain the channel only, with no new private dialog.
	chats := svc.repos.Users.GetUserChats(ctx, sub)
	if len(chats) != 1 || chats[0].ID != chatID || chats[0].Type != chatTypeChannel {
		t.Fatalf("subscriber chats after join = %+v, want only the channel", chats)
	}
}

func TestJoinAsExistingMemberDoesNotConsumeTheInvite(t *testing.T) {
	svc, ownerID, chatID := channelFixture(t, ChannelModeServer)
	ctx := context.Background()

	maxUses := 1
	invite, err := svc.CreateInvite(ctx, ownerID, chatID, nil, &maxUses)
	if err != nil {
		t.Fatalf("create invite: %v", err)
	}

	sub := newSubscriber(t, svc, "sub")
	if _, err := svc.JoinInvite(ctx, sub, invite.Token); err != nil {
		t.Fatalf("first join: %v", err)
	}

	// The owner is already a member: opening the link again must not spend
	// the only remaining use.
	if _, err := svc.JoinInvite(ctx, ownerID, invite.Token); err != nil {
		t.Fatalf("owner rejoin: %v", err)
	}

	stored, ok := svc.repos.Invites.GetInvite(ctx, invite.Token)
	if !ok {
		t.Fatal("invite missing")
	}
	if stored.Uses != 1 {
		t.Fatalf("uses = %d, want 1", stored.Uses)
	}
}

func TestExhaustedInviteIsRefused(t *testing.T) {
	svc, ownerID, chatID := channelFixture(t, ChannelModeServer)
	ctx := context.Background()

	maxUses := 1
	invite, err := svc.CreateInvite(ctx, ownerID, chatID, nil, &maxUses)
	if err != nil {
		t.Fatalf("create invite: %v", err)
	}

	first := newSubscriber(t, svc, "first")
	if _, err := svc.JoinInvite(ctx, first, invite.Token); err != nil {
		t.Fatalf("first join: %v", err)
	}

	second := newSubscriber(t, svc, "second")
	_, err = svc.JoinInvite(ctx, second, invite.Token)
	if !errors.Is(err, store.ErrInviteExhausted) {
		t.Fatalf("second join error = %v, want ErrInviteExhausted", err)
	}
}

func TestRevokedAndExpiredInvitesAreRefused(t *testing.T) {
	svc, ownerID, chatID := channelFixture(t, ChannelModeServer)
	ctx := context.Background()

	revoked, err := svc.CreateInvite(ctx, ownerID, chatID, nil, nil)
	if err != nil {
		t.Fatalf("create invite: %v", err)
	}
	if err := svc.RevokeInvite(ctx, ownerID, revoked.Token); err != nil {
		t.Fatalf("revoke: %v", err)
	}

	if _, err := svc.PreviewInvite(ctx, revoked.Token); !errors.Is(err, store.ErrInviteRevoked) {
		t.Fatalf("revoked preview error = %v, want ErrInviteRevoked", err)
	}
	invites, err := svc.ListInvites(ctx, ownerID, chatID)
	if err != nil {
		t.Fatalf("list invites: %v", err)
	}
	if len(invites) != 1 || invites[0].Token != revoked.Token || invites[0].RevokedAt == nil {
		t.Fatalf("listed invites after revoke = %+v", invites)
	}

	sub := newSubscriber(t, svc, "sub")
	if _, err := svc.JoinInvite(ctx, sub, revoked.Token); !errors.Is(err, store.ErrInviteRevoked) {
		t.Fatalf("revoked join error = %v, want ErrInviteRevoked", err)
	}

	// The service refuses a non-positive TTL, so an already-expired row is
	// minted straight through the store, as a clock skew would leave it.
	past := time.Now().UTC().Add(-time.Minute)
	expired, err := svc.repos.Invites.CreateInvite(ctx, chatID, ownerID, &past, nil)
	if err != nil {
		t.Fatalf("create expired invite: %v", err)
	}
	if _, err := svc.JoinInvite(ctx, sub, expired.Token); !errors.Is(err, store.ErrInviteExpired) {
		t.Fatalf("expired join error = %v, want ErrInviteExpired", err)
	}
}

func TestPreviewInviteDoesNotConsume(t *testing.T) {
	svc, ownerID, chatID := channelFixture(t, ChannelModeServer)
	ctx := context.Background()

	maxUses := 1
	invite, err := svc.CreateInvite(ctx, ownerID, chatID, nil, &maxUses)
	if err != nil {
		t.Fatalf("create invite: %v", err)
	}

	preview, err := svc.PreviewInvite(ctx, invite.Token)
	if err != nil {
		t.Fatalf("preview: %v", err)
	}
	if preview.ChatID != chatID {
		t.Fatalf("preview chat = %q, want %q", preview.ChatID, chatID)
	}

	stored, ok := svc.repos.Invites.GetInvite(ctx, invite.Token)
	if !ok {
		t.Fatal("invite missing")
	}
	if stored.Uses != 0 {
		t.Fatalf("preview consumed the invite: uses = %d", stored.Uses)
	}
}

// TestConcurrentUseInviteRespectsMaxUses drives the store call that the join
// path uses: the write transaction must serialise the check and the increment,
// otherwise two racers both see a free slot.
func TestConcurrentUseInviteRespectsMaxUses(t *testing.T) {
	svc, ownerID, chatID := channelFixture(t, ChannelModeServer)
	ctx := context.Background()

	maxUses := 1
	invite, err := svc.CreateInvite(ctx, ownerID, chatID, nil, &maxUses)
	if err != nil {
		t.Fatalf("create invite: %v", err)
	}

	const racers = 5
	var (
		wg        sync.WaitGroup
		mu        sync.Mutex
		succeeded int
	)

	for range racers {
		wg.Go(func() {
			if _, err := svc.repos.Invites.UseInvite(ctx, invite.Token); err == nil {
				mu.Lock()
				succeeded++
				mu.Unlock()
			}
		})
	}
	wg.Wait()

	if succeeded != maxUses {
		t.Fatalf("successful uses = %d, want %d", succeeded, maxUses)
	}
}

func TestChannelHandleSharesTheUserNamespace(t *testing.T) {
	svc, ownerID, _ := channelFixture(t, ChannelModeServer)
	ctx := context.Background()

	// "owner" already belongs to a user: a channel must not take it.
	_, err := svc.CreateChannel(ctx, ownerID, "Other", "", ChannelModeServer, "owner")
	if !errors.Is(err, ErrHandleTaken) {
		t.Fatalf("channel with a taken handle error = %v, want ErrHandleTaken", err)
	}

	channel, err := svc.CreateChannel(ctx, ownerID, "Other", "", ChannelModeServer, "news")
	if err != nil {
		t.Fatalf("create channel with a free handle: %v", err)
	}

	// The reverse direction: a new user must not register a channel's handle.
	//nolint:dogsled // registering a user returns a user, a session and a
	// token; only the error matters here.
	_, _, _, err = svc.repos.Users.CreateUserWithSession(
		ctx, "clash@example.com", "news", "Clash", "", "dev", "dev", "", time.Hour,
	)
	if !errors.Is(err, store.ErrNicknameTaken) {
		t.Fatalf("user with a channel handle error = %v, want ErrNicknameTaken", err)
	}

	// Re-saving the same handle on the same channel is not a collision.
	same := "news"
	if _, err := svc.UpdateChannelProfile(ctx, ownerID, channel.ID, nil, &same); err != nil {
		t.Fatalf("re-saving the current handle: %v", err)
	}
}

func TestBotInAChannelBecomesAdminAndIsRefusedInAGroup(t *testing.T) {
	svc, ownerID, chatID := channelFixture(t, ChannelModeServer)
	ctx := context.Background()

	// The id must look local: AddChatMember reads the domain from it.
	bot := &model.User{
		ID:       "helper:" + svc.ServerDomain(),
		Email:    "bot@example.com",
		Username: "helper",
		IsBot:    true,
	}
	if err := svc.repos.Bots.CreateBotUser(ctx, bot); err != nil {
		t.Fatalf("create bot user: %v", err)
	}

	if _, err := svc.AddChatMember(ctx, chatID, bot.ID); err != nil {
		t.Fatalf("add bot to channel: %v", err)
	}

	chat, ok := svc.repos.Chats.GetChat(ctx, chatID)
	if !ok {
		t.Fatal("channel missing")
	}
	if chat.Roles[bot.ID] != store.RoleAdmin {
		t.Fatalf("bot role = %q, want admin", chat.Roles[bot.ID])
	}

	group, err := svc.repos.Chats.CreateGroupChat(ctx, "Group", ownerID, nil, "")
	if err != nil {
		t.Fatalf("create group: %v", err)
	}
	if _, err := svc.AddChatMember(ctx, group.ID, bot.ID); !errors.Is(err, ErrBotGroupMember) {
		t.Fatalf("add bot to group error = %v, want ErrBotGroupMember", err)
	}
}
