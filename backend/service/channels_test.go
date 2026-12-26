package service

import (
	"context"
	"errors"
	"testing"
	"time"

	"fast_chat/model"
	"fast_chat/store"
)

// channelChat builds a channel with the given roles. The owner is always in the
// member list; Roles is the projection GetChat fills from chat_members.
func channelChat(owner string, roles map[string]string) *model.Chat {
	members := make([]string, 0, len(roles))
	for id := range roles {
		members = append(members, id)
	}

	return &model.Chat{
		ID:             "chan1",
		Type:           chatTypeChannel,
		OwnerID:        owner,
		EncryptionMode: ChannelModeE2EE,
		Members:        members,
		Roles:          roles,
	}
}

func TestRoleOfChannelRoles(t *testing.T) {
	chat := channelChat("alice", map[string]string{
		"alice": store.RoleOwner,
		"bob":   store.RoleAdmin,
		"carol": store.RoleSubscriber,
	})

	cases := map[string]string{
		"alice": store.RoleOwner,
		"bob":   store.RoleAdmin,
		"carol": store.RoleSubscriber,
		"dave":  "",
	}
	for userID, want := range cases {
		if got := RoleOf(chat, userID); got != want {
			t.Errorf("RoleOf(%s) = %q, want %q", userID, got, want)
		}
	}
}

func TestRoleOfFallsBackToOwnerWhenRoleColumnIsEmpty(t *testing.T) {
	// A row written before the migration has an empty role; the owner is
	// still the owner because chats.owner_id says so.
	chat := &model.Chat{
		ID:      "chan1",
		Type:    chatTypeChannel,
		OwnerID: "alice",
		Members: []string{"alice", "bob"},
		Roles:   map[string]string{"alice": "", "bob": ""},
	}

	if got := RoleOf(chat, "alice"); got != store.RoleOwner {
		t.Fatalf("RoleOf(alice) = %q, want owner", got)
	}
	if got := RoleOf(chat, "bob"); got != store.RoleMember {
		t.Fatalf("RoleOf(bob) = %q, want member", got)
	}
}

func TestCanPostInChannel(t *testing.T) {
	chat := channelChat("alice", map[string]string{
		"alice": store.RoleOwner,
		"bob":   store.RoleAdmin,
		"carol": store.RoleSubscriber,
	})

	if !CanPost(chat, "alice") {
		t.Error("owner must be able to post")
	}
	if !CanPost(chat, "bob") {
		t.Error("admin must be able to post")
	}
	if CanPost(chat, "carol") {
		t.Error("subscriber must not be able to post")
	}
	if CanPost(chat, "dave") {
		t.Error("a non-member must not be able to post")
	}
}

func TestCanPostOutsideChannelStaysPermissive(t *testing.T) {
	// Groups and private chats keep their pre-channel behaviour: any member
	// may post.
	group := &model.Chat{
		ID:      "g1",
		Type:    chatTypeGroup,
		OwnerID: "alice",
		Members: []string{"alice", "bob"},
		Roles:   map[string]string{"alice": store.RoleOwner, "bob": store.RoleMember},
	}
	if !CanPost(group, "bob") {
		t.Error("a group member must still be able to post")
	}
	if CanPost(group, "carol") {
		t.Error("a non-member must not be able to post")
	}
}

func TestCanManageChannelAdmins(t *testing.T) {
	chat := channelChat("alice", map[string]string{
		"alice": store.RoleOwner,
		"bob":   store.RoleAdmin,
		"carol": store.RoleSubscriber,
	})

	if !CanManage(chat, "alice") || !CanManage(chat, "bob") {
		t.Error("owner and admins must be able to manage the channel")
	}
	if CanManage(chat, "carol") {
		t.Error("a subscriber must not manage the channel")
	}
	// Managing admins (and deleting the channel) stays with the owner.
	if CanManageAdmins(chat, "bob") {
		t.Error("an admin must not manage other admins")
	}
	if !CanManageAdmins(chat, "alice") {
		t.Error("the owner must manage admins")
	}
}

func TestCanManageGroupStaysOwnerOnly(t *testing.T) {
	group := &model.Chat{
		ID:      "g1",
		Type:    chatTypeGroup,
		OwnerID: "alice",
		Members: []string{"alice", "bob"},
		Roles:   map[string]string{"alice": store.RoleOwner, "bob": store.RoleAdmin},
	}

	if CanManage(group, "bob") {
		t.Error("a group admin role must not grant management: groups are owner-only")
	}
	if !CanManage(group, "alice") {
		t.Error("the group owner must manage the group")
	}
}

func TestSubscriberCannotSendMessage(t *testing.T) {
	svc := newTestService(t)

	ctx := context.Background()

	owner, err := svc.repos.Users.CreateUser(ctx, "owner@example.com", "chan-owner", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatalf("create owner: %v", err)
	}
	subscriber, err := svc.repos.Users.CreateUser(ctx, "sub@example.com", "chan-sub", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatalf("create subscriber: %v", err)
	}

	chat, err := svc.repos.Chats.CreateChannel(ctx, "News", owner.ID, "", ChannelModeServer, "")
	if err != nil {
		t.Fatalf("create channel: %v", err)
	}
	if err := svc.repos.Chats.AddChatMember(ctx, chat.ID, subscriber.ID, MaxGroupMembers); err != nil {
		t.Fatalf("add subscriber: %v", err)
	}
	if err := svc.repos.Chats.SetMemberRole(ctx, chat.ID, subscriber.ID, store.RoleSubscriber); err != nil {
		t.Fatalf("set subscriber role: %v", err)
	}

	full, ok := svc.repos.Chats.GetChat(ctx, chat.ID)
	if !ok {
		t.Fatal("channel not found after create")
	}

	msg, _, err := svc.SendMessageWithResult(ctx, full, "", subscriber.ID, "ChanSub", &SendMessageInput{
		Text: "subscriber post",
	})
	if !errors.Is(err, ErrChannelReadOnly) {
		t.Fatalf("subscriber send error = %v, want ErrChannelReadOnly", err)
	}
	if msg != nil {
		t.Fatal("subscriber must not get a stored message back")
	}

	ownerMsg, _, err := svc.SendMessageWithResult(ctx, full, "", owner.ID, "ChanOwner", &SendMessageInput{
		Text: "owner post",
	})
	if err != nil {
		t.Fatalf("owner send: %v", err)
	}
	if ownerMsg == nil {
		t.Fatal("owner must be able to post")
	}
}
