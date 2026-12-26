package service

import (
	"context"
	"encoding/json"
	"testing"
	"time"

	"fast_chat/model"
)

func TestFederatedBotMessageKeepsKeyboardAndLocation(t *testing.T) {
	s := newFedTestService(t)
	ctx := context.Background()
	chat := &model.Chat{
		ID: "bot-chat", Type: "private", BotID: "bot:rem",
		Members: []string{"alice:loc", "bot:rem"}, RemoteServer: "rem",
		CreatedAt: time.Now().UTC(),
	}
	if err := s.repos.Chats.CreateRemoteChat(ctx, chat); err != nil {
		t.Fatal(err)
	}
	markup := &model.InlineKeyboardMarkup{InlineKeyboard: [][]model.InlineKeyboardButton{{
		{Text: "Approve", CallbackData: "ea:once:1"},
	}}}
	msg, err := s.SendFederatedMessage(ctx, chat, &FederatedInboundMessage{
		ID: "m1", FromID: "bot:rem", FromNick: "Remote bot", Text: "choose",
		Location: &model.Location{Lat: 55.7, Lng: 37.6}, ReplyMarkup: markup,
	}, MaxMessageLen)
	if err != nil {
		t.Fatal(err)
	}
	if msg.ReplyMarkup == nil || msg.ReplyMarkup.InlineKeyboard[0][0].Text != "Approve" {
		t.Fatalf("markup = %+v", msg.ReplyMarkup)
	}
	if msg.Location == nil || msg.Location.Lat != 55.7 {
		t.Fatalf("location = %+v", msg.Location)
	}
	stored, err := s.repos.Messages.GetMessage(ctx, chat.ID, msg.ID)
	if err != nil {
		t.Fatal(err)
	}
	if stored.ReplyMarkup == nil || stored.Location == nil {
		t.Fatalf("stored attachment missing: %+v", stored)
	}

	// A federated edit with replyMarkup=null clears the keyboard after a
	// callback was handled on the owning server.
	nullMarkup := json.RawMessage("null")
	updated, err := s.EditFederatedMessage(ctx, chat, msg.ID, "", &DecodedEditRequest{
		Text: "resolved", ReplyMarkup: nullMarkup,
	}, 0)
	if err != nil {
		t.Fatal(err)
	}
	if updated.ReplyMarkup != nil {
		t.Fatalf("markup not cleared: %+v", updated.ReplyMarkup)
	}
}
