package service

import (
	"context"
	"strings"
	"testing"
	"time"

	"fast_chat/model"
)

func TestSendMessageStoresOnlyMemberMentions(t *testing.T) {
	s := newFedTestService(t)
	ctx := context.Background()
	alice := createChatListUser(t, s, "alice")
	bob := createChatListUser(t, s, "bob")
	chat, err := s.CreateGroupChat(ctx, alice.ID, "Team", []string{bob.ID})
	if err != nil {
		t.Fatal(err)
	}
	chatModel, ok := s.repos.Chats.GetChat(ctx, chat.ID)
	if !ok {
		t.Fatal("group chat missing")
	}
	msg, err := s.SendMessage(ctx, chatModel, "", alice.ID, alice.Username, &SendMessageInput{
		ID: "m1", Text: "hi @bob", MentionIDs: []string{bob.ID, "outsider:test", bob.ID},
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(msg.Mentions) != 1 || msg.Mentions[0] != bob.ID {
		t.Fatalf("mentions = %v, want only bob", msg.Mentions)
	}
	// The chat list exposes the unread mention counter to the recipient.
	if err := s.repos.Reads.SetChatLastRead(ctx, chat.ID, bob.ID, time.Now().Add(-time.Hour)); err != nil {
		t.Fatal(err)
	}
	resp, err := s.Sync(ctx, bob.ID, time.Now().Add(-time.Hour), "", 100)
	if err != nil {
		t.Fatal(err)
	}
	found := false
	for _, view := range resp.Chats {
		if view.ID == chat.ID {
			found = true
			if view.MentionCount != 1 {
				t.Fatalf("mentionCount = %d, want 1", view.MentionCount)
			}
		}
	}
	if !found {
		t.Fatal("chat not in sync")
	}
}

func TestMentionPushPayload(t *testing.T) {
	s := newPushTestService(t)
	mock := &mockPushService{sent: make(chan []byte, 1)}
	s.push = mock
	alice := registerPushTestUser(t, s, "alice")
	bob := registerPushTestUser(t, s, "bob")
	if _, err := s.repos.Push.AddPushSubscriptionForSession(context.Background(), bob.ID, "", "https://fcm.googleapis.com/fcm/send/xyz", "dGVzdA==", "aHVl"); err != nil {
		t.Fatal(err)
	}
	chat, err := s.repos.Chats.CreateChat(context.Background(), alice.ID, bob.ID, "")
	if err != nil {
		t.Fatal(err)
	}
	msg := &model.Message{ID: "m1", ChatID: chat.ID, FromID: alice.ID, FromNick: alice.Username, Mentions: []string{bob.ID}}
	s.SendPushForMessage(context.Background(), chat, msg, "", bob.ID)
	select {
	case payload := <-mock.sent:
		text := string(payload)
		if !strings.Contains(text, `"mention":true`) || !strings.Contains(text, "You were mentioned") {
			t.Fatalf("payload = %s", text)
		}
	case <-time.After(time.Second):
		t.Fatal("mention push was not sent")
	}
}

func TestEditMessageReplacesMentionsAndCounts(t *testing.T) {
	s := newFedTestService(t)
	ctx := context.Background()
	alice := createChatListUser(t, s, "alice")
	bob := createChatListUser(t, s, "bob")
	chat, err := s.CreateGroupChat(ctx, alice.ID, "Team", []string{bob.ID})
	if err != nil {
		t.Fatal(err)
	}
	chatModel, ok := s.repos.Chats.GetChat(ctx, chat.ID)
	if !ok {
		t.Fatal("group chat missing")
	}
	msg, err := s.SendMessage(ctx, chatModel, "", alice.ID, alice.Username, &SendMessageInput{
		ID: "m-edit", Text: "hello",
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(msg.Mentions) != 0 {
		t.Fatalf("initial mentions = %v, want none", msg.Mentions)
	}
	if err := s.repos.Reads.SetChatLastRead(ctx, chat.ID, bob.ID, msg.CreatedAt.Add(-time.Minute)); err != nil {
		t.Fatal(err)
	}
	withMentions := []string{bob.ID, "outsider:test"}
	updated, edit, err := s.EditMessage(ctx, chat.ID, "", msg.ID, alice.ID, &DecodedEditRequest{
		Text: "hello @bob", Mentions: &withMentions,
	}, 300)
	if err != nil {
		t.Fatal(err)
	}
	if len(updated.Mentions) != 1 || updated.Mentions[0] != bob.ID {
		t.Fatalf("updated mentions = %v, want only bob", updated.Mentions)
	}
	if !edit.SetMentions || len(edit.Mentions) != 1 || edit.Mentions[0] != bob.ID {
		t.Fatalf("edit payload mentions = %v set=%v", edit.Mentions, edit.SetMentions)
	}
	stored, err := s.repos.Messages.GetMessage(ctx, chat.ID, msg.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(stored.Mentions) != 1 || stored.Mentions[0] != bob.ID {
		t.Fatalf("stored mentions = %v, want only bob", stored.Mentions)
	}
	resp, err := s.Sync(ctx, bob.ID, msg.CreatedAt.Add(-time.Hour), "", 100)
	if err != nil {
		t.Fatal(err)
	}
	for _, view := range resp.Chats {
		if view.ID == chat.ID && view.MentionCount != 1 {
			t.Fatalf("mentionCount = %d, want 1", view.MentionCount)
		}
	}
	empty := []string{}
	cleared, _, err := s.EditMessage(ctx, chat.ID, "", msg.ID, alice.ID, &DecodedEditRequest{
		Text: "hello again", Mentions: &empty,
	}, 300)
	if err != nil {
		t.Fatal(err)
	}
	if len(cleared.Mentions) != 0 {
		t.Fatalf("cleared mentions = %v, want none", cleared.Mentions)
	}
	stored, err = s.repos.Messages.GetMessage(ctx, chat.ID, msg.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(stored.Mentions) != 0 {
		t.Fatalf("stored cleared mentions = %v, want none", stored.Mentions)
	}
}
