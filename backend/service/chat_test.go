package service

import (
	"context"
	"strings"
	"testing"
	"unicode/utf8"

	"fast_chat/model"
)

func TestIsMember(t *testing.T) {
	chat := &model.Chat{
		ID:      "chat1",
		Members: []string{"alice", "bob"},
	}

	if !IsMember(chat, "alice") {
		t.Error("expected alice to be a member")
	}
	if !IsMember(chat, "bob") {
		t.Error("expected bob to be a member")
	}
	if IsMember(chat, "carol") {
		t.Error("expected carol to not be a member")
	}
}

func TestIsOwner(t *testing.T) {
	chat := &model.Chat{
		ID:      "chat1",
		OwnerID: "alice",
	}

	if !IsOwner(chat, "alice") {
		t.Error("expected alice to be the owner")
	}
	if IsOwner(chat, "bob") {
		t.Error("expected bob to not be the owner")
	}

	noOwner := &model.Chat{ID: "chat2"}
	if IsOwner(noOwner, "alice") {
		t.Error("expected no one to own a chat without an owner")
	}
}

func TestCollectChatAndMemberIDs(t *testing.T) {
	chats := []*model.Chat{
		{ID: "c1", Members: []string{"alice", "bob"}},
		{ID: "c2", Members: []string{"bob", "carol"}},
		{ID: "c1", Members: []string{"alice"}},
	}

	chatIDs, memberIDs := collectChatAndMemberIDs(chats)

	if len(chatIDs) != 2 || chatIDs[0] != "c1" || chatIDs[1] != "c2" {
		t.Fatalf("chatIDs = %v, want [c1 c2]", chatIDs)
	}

	if len(memberIDs) != 3 {
		t.Fatalf("memberIDs = %v, want 3 deduplicated members", memberIDs)
	}
}

func TestGroupMemberNotFoundError(t *testing.T) {
	err := &GroupMemberNotFoundError{ID: "missing"}
	if got := err.Error(); got != "user not found: missing" {
		t.Errorf("GroupMemberNotFoundError.Error() = %q, want %q", got, "user not found: missing")
	}
}

// The preview truncates by runes, not bytes, so a Cyrillic or emoji body is not
// cut in the middle of a character.
func TestLastMessageViewTruncatesByRunes(t *testing.T) {
	view := lastMessageView(&model.Message{
		ID:     "m1",
		FromID: "bob",
		Text:   strings.Repeat("я", lastMessageTextMaxRunes+50),
	}, nil)

	if got := utf8.RuneCountInString(view.Text); got != lastMessageTextMaxRunes {
		t.Fatalf("preview length = %d runes, want %d", got, lastMessageTextMaxRunes)
	}
	if !utf8.ValidString(view.Text) {
		t.Fatal("preview is not valid UTF-8")
	}
}

func TestLastMessageViewStripsControlAndBidi(t *testing.T) {
	view := lastMessageView(&model.Message{
		ID:     "m1",
		FromID: "bob",
		Text:   "a\x00b\u202Ec\u2066d\ne",
	}, nil)

	if view.Text != "abcde" {
		t.Fatalf("preview = %q, want %q", view.Text, "abcde")
	}
}

func TestLastMessageViewFileKindPriority(t *testing.T) {
	cases := []struct {
		files []model.FileInfo
		want  string
	}{
		{[]model.FileInfo{{FileType: "file"}, {FileType: "photo"}}, "photo"},
		{[]model.FileInfo{{FileType: "audio"}, {FileType: "video"}}, "video"},
		{[]model.FileInfo{{FileType: "file"}, {FileType: "audio"}}, "audio"},
		{[]model.FileInfo{{FileType: "file"}}, "file"},
	}

	for _, c := range cases {
		view := lastMessageView(&model.Message{ID: "m1", FromID: "bob"}, c.files)
		if view.Kind != c.want {
			t.Errorf("kind for %v = %q, want %q", c.files, view.Kind, c.want)
		}
	}
}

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
