package service

import (
	"context"
	"testing"
	"time"
)

func TestChannelMarkReadUsesViewCounter(t *testing.T) {
	svc, _ := newHubbedTestService(t)
	rec := &eventRecorder{}
	svc.events = rec
	ctx := context.Background()

	owner, err := svc.repos.Users.CreateUser(ctx, "owner@example.com", "owner", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	sub, err := svc.repos.Users.CreateUser(ctx, "sub@example.com", "sub", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	chat, err := svc.CreateChannel(ctx, owner.ID, "News", "", ChannelModeServer, "news")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := svc.AddChatMember(ctx, chat.ID, sub.ID); err != nil {
		t.Fatal(err)
	}
	full, ok := svc.repos.Chats.GetChat(ctx, chat.ID)
	if !ok {
		t.Fatal("channel not found")
	}
	msg, _, err := svc.SendMessageWithResult(ctx, full, "", owner.ID, "Owner", &SendMessageInput{
		ID: "post-1", Text: "hello channel",
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := svc.MarkMessagesRead(ctx, chat.ID, sub.ID, []string{msg.ID}); err != nil {
		t.Fatalf("MarkMessagesRead: %v", err)
	}

	var views, reads int
	for _, event := range rec.all() {
		if event.UserID != owner.ID {
			continue
		}
		switch event.Event.Event {
		case eventMessageViews:
			data, ok := event.Event.Data.(map[string]any)
			if !ok || data[keyMessageID] != msg.ID || data["viewCount"] != 1 {
				t.Fatalf("views event = %#v", event.Event.Data)
			}
			views++
		case eventMessageRead:
			reads++
		}
	}
	if views != 1 || reads != 0 {
		t.Fatalf("views events=%d read events=%d, want 1/0", views, reads)
	}

	messages, _, err := svc.GetMessages(ctx, full, owner.ID, 10, "", nil)
	if err != nil || len(messages) != 1 {
		t.Fatalf("GetMessages = %v err=%v", messages, err)
	}
	if messages[0].ViewCount != 1 || len(messages[0].ReadBy) != 0 {
		t.Fatalf("own channel message = %+v, want viewCount=1 and no readBy", messages[0])
	}
}
