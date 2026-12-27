package service

import (
	"context"
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"testing"
	"time"

	"fast_chat/model"
)

// TestSyncIncludesFederatedMessage is the end-to-end regression for inbound
// peer messages never reaching a catch-up sync: such rows were stored with a
// frozen updated_at and failed the delta's `updated_at >= since` filter, so a
// client that was offline at the time only ever saw them live over SSE.
func TestSyncIncludesFederatedMessage(t *testing.T) {
	s := newFedTestService(t)
	ctx := context.Background()

	if _, err := s.repos.Users.CreateUser(ctx, "a@t.local", "a", "loc", time.Hour); err != nil {
		t.Fatal(err)
	}

	chat := &model.Chat{
		ID:           "c1",
		Members:      []string{"a:loc", "b:rem"},
		RemoteServer: "rem",
		CreatedAt:    time.Now().UTC(),
	}
	if err := s.repos.Chats.CreateRemoteChat(ctx, chat); err != nil {
		t.Fatal(err)
	}

	if _, err := s.SendFederatedMessage(ctx, chat, &FederatedInboundMessage{
		ID:       "m1",
		FromID:   "b:rem",
		FromNick: "remote",
		Text:     "hello",
	}, MaxMessageLen); err != nil {
		t.Fatal(err)
	}

	resp, err := s.Sync(ctx, "a:loc", time.Now().UTC().Add(-time.Hour), "", 0)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(resp.Messages) != 1 || resp.Messages[0].ID != "m1" {
		t.Fatalf("sync delta omitted the federated message, got %d messages", len(resp.Messages))
	}
}

func TestCreateFederatedGroupReplica(t *testing.T) {
	s := newFedTestService(t)
	ctx := context.Background()

	if _, err := s.repos.Users.CreateUser(ctx, "alice@test.local", "alice", "localhost:8080", time.Hour); err != nil {
		t.Fatal(err)
	}

	view, already, err := s.CreateFederatedGroup(
		ctx, "group-1", "Trip", "owner:remote.test",
		[]string{"owner:remote.test", "alice:localhost:8080"},
		"remote.test", "localhost:8080",
	)
	if err != nil {
		t.Fatal(err)
	}
	if already || view.ID != "group-1" {
		t.Fatalf("view = %+v already=%v", view, already)
	}
	chat, ok := s.repos.Chats.GetChat(ctx, "group-1")
	if !ok || chat.Type != "group" || chat.RemoteServer != "remote.test" {
		t.Fatalf("chat = %+v", chat)
	}

	if _, already, err := s.CreateFederatedGroup(
		ctx, "group-1", "Trip", "owner:remote.test",
		[]string{"owner:remote.test", "alice:localhost:8080"},
		"remote.test", "localhost:8080",
	); err != nil || !already {
		t.Fatalf("second create: already=%v err=%v", already, err)
	}
}

// A peer may not force a membership of a local account that does not exist:
// the ghost would keep a phantom row in every member list forever.

// A peer may not force a membership of a local account that does not exist:
// the ghost would keep a phantom row in every member list forever.
func TestCreateFederatedGroupRejectsGhostLocalMember(t *testing.T) {
	s := newFedTestService(t)
	ctx := context.Background()

	_, _, err := s.CreateFederatedGroup(
		ctx, "group-1", "Trip", "owner:remote.test",
		[]string{"owner:remote.test", "ghost:localhost:8080"},
		"remote.test", "localhost:8080",
	)
	if !errors.Is(err, ErrFederatedMembersNotValid) {
		t.Fatalf("error = %v, want ErrFederatedMembersNotValid", err)
	}

	if _, ok := s.repos.Chats.GetChat(ctx, "group-1"); ok {
		t.Fatal("the chat was created with a ghost member")
	}
}

func TestCreateFederatedGroupRejectsOverlongName(t *testing.T) {
	s := newFedTestService(t)
	ctx := context.Background()

	if _, err := s.repos.Users.CreateUser(ctx, "alice@test.local", "alice", "localhost:8080", time.Hour); err != nil {
		t.Fatal(err)
	}

	_, _, err := s.CreateFederatedGroup(
		ctx, "group-1", strings.Repeat("x", groupNameMaxLen+1), "owner:remote.test",
		[]string{"owner:remote.test", "alice:localhost:8080"},
		"remote.test", "localhost:8080",
	)
	if !errors.Is(err, ErrGroupNameInvalid) {
		t.Fatalf("error = %v, want ErrGroupNameInvalid", err)
	}
}

func TestCreateGroupChatReplicatesToOwner(t *testing.T) {
	s := newFedTestService(t)
	ctx := context.Background()
	owner, err := s.repos.Users.CreateUser(ctx, "alice@test.local", "alice", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	fed := &fakeFederationClient{}
	s.SetFederationClient(fed)

	view, err := s.CreateGroupChat(ctx, owner.ID, "Remote group", []string{"bob:remote.test"})
	if err != nil {
		t.Fatal(err)
	}
	if len(view.Members) != 2 {
		t.Fatalf("members = %v", view.Members)
	}
	if len(fed.requests) != 1 || fed.requests[0] != "https://remote.test/api/federated/groups" {
		t.Fatalf("federation requests = %v", fed.requests)
	}
	chat, ok := s.repos.Chats.GetChat(ctx, view.ID)
	if !ok || chat.Type != "group" || chat.RemoteServer != "" {
		t.Fatalf("owner chat = %+v", chat)
	}
}

func TestForwardFederatedGroupMessageSkipsSenderReplica(t *testing.T) {
	s := newFedTestService(t)
	ctx := context.Background()
	owner, err := s.repos.Users.CreateUser(ctx, "alice@test.local", "alice", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	fed := &fakeFederationClient{}
	s.SetFederationClient(fed)

	view, err := s.CreateGroupChat(ctx, owner.ID, "Remote group", []string{
		"bob:remote.test",
		"carol:other.test",
	})
	if err != nil {
		t.Fatal(err)
	}
	fed.requests = nil

	chat, ok := s.repos.Chats.GetChat(ctx, view.ID)
	if !ok {
		t.Fatal("group missing")
	}
	s.forwardFederatedGroupMessage(ctx, chat, &FederatedInboundMessage{
		ID:       "m1",
		FromID:   "bob:remote.test",
		FromNick: "bob",
		Text:     "hello",
	})

	if len(fed.requests) != 1 || fed.requests[0] != "https://other.test/api/federated/chats/"+view.ID+"/messages" {
		t.Fatalf("forward requests = %v", fed.requests)
	}
}

func TestSendFederatedMessageStoresRemoteAttachment(t *testing.T) {
	s := newFedTestService(t)
	ctx := context.Background()
	if _, err := s.repos.Users.CreateUser(ctx, "alice@test.local", "alice", "localhost:8080", time.Hour); err != nil {
		t.Fatal(err)
	}
	view, _, err := s.CreateFederatedChat(ctx, "fed-file-chat",
		[]string{"alice:localhost:8080", "bob:remote.test"}, "remote.test", "localhost:8080", "")
	if err != nil {
		t.Fatal(err)
	}
	chat, ok := s.repos.Chats.GetChat(ctx, view.ID)
	if !ok {
		t.Fatal("chat missing")
	}

	msg, err := s.SendFederatedMessage(ctx, chat, &FederatedInboundMessage{
		ID:       "m-file",
		FromID:   "bob:remote.test",
		FromNick: "bob",
		Text:     "",
		Files: []model.FileInfo{{
			ID:           "f1",
			Hash:         "hash",
			MimeType:     "image/png",
			Size:         42,
			OriginalName: "photo.png",
		}},
	}, 4096)
	if err != nil {
		t.Fatal(err)
	}
	if len(msg.Files) != 1 || msg.Files[0].ID != "f1" {
		t.Fatalf("message files = %+v", msg.Files)
	}
	file, err := s.repos.Files.GetFile(ctx, "f1")
	if err != nil || file.RemoteServer != "remote.test" || file.StoragePath != "" {
		t.Fatalf("file = %+v err=%v", file, err)
	}
}

func TestFederatedGroupMembershipFanout(t *testing.T) {
	s := newFedTestService(t)
	ctx := context.Background()
	owner, err := s.repos.Users.CreateUser(ctx, "alice@test.local", "alice", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	fed := &fakeFederationClient{}
	s.SetFederationClient(fed)

	view, err := s.CreateGroupChat(ctx, owner.ID, "Group", []string{"bob:remote.test"})
	if err != nil {
		t.Fatal(err)
	}
	fed.requests = nil

	if _, err := s.AddChatMember(ctx, view.ID, "carol:other.test"); err != nil {
		t.Fatal(err)
	}
	if len(fed.requests) < 2 {
		t.Fatalf("add member requests = %v", fed.requests)
	}

	fed.requests = nil
	if _, err := s.RemoveChatMember(ctx, view.ID, "carol:other.test", owner.ID); err != nil {
		t.Fatal(err)
	}
	if len(fed.requests) < 2 {
		t.Fatalf("remove member requests = %v", fed.requests)
	}
}

func TestFederatedGroupRenameAndDeleteFanout(t *testing.T) {
	s := newFedTestService(t)
	ctx := context.Background()
	owner, err := s.repos.Users.CreateUser(ctx, "alice@test.local", "alice", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	fed := &fakeFederationClient{}
	s.SetFederationClient(fed)

	view, err := s.CreateGroupChat(ctx, owner.ID, "Group", []string{"bob:remote.test"})
	if err != nil {
		t.Fatal(err)
	}
	fed.requests = nil
	if _, err := s.UpdateChatName(ctx, view.ID, "Renamed"); err != nil {
		t.Fatal(err)
	}
	if len(fed.requests) != 1 || fed.requests[0] != "https://remote.test/api/federated/groups/"+view.ID {
		t.Fatalf("rename requests = %v", fed.requests)
	}

	fed.requests = nil
	chat, ok := s.repos.Chats.GetChat(ctx, view.ID)
	if !ok {
		t.Fatal("chat missing")
	}
	if err := s.DeleteChat(ctx, chat); err != nil {
		t.Fatal(err)
	}
	if len(fed.requests) != 1 || fed.requests[0] != "https://remote.test/api/federated/groups/"+view.ID {
		t.Fatalf("delete requests = %v", fed.requests)
	}
}

// A peer may not attach an existing local file of somebody outside the chat to
// its own message: that would hand the file's bytes to the members.

// A peer may not attach an existing local file of somebody outside the chat to
// its own message: that would hand the file's bytes to the members.
func TestSendFederatedMessageRejectsAFileOfANonMember(t *testing.T) {
	s := newFedTestService(t)
	ctx := context.Background()

	chat := &model.Chat{
		ID: "c1", Members: []string{"a:localhost:8080", "b:remote.test"},
		RemoteServer: "remote.test", CreatedAt: time.Now().UTC(),
	}
	if err := s.repos.Chats.CreateRemoteChat(ctx, chat); err != nil {
		t.Fatal(err)
	}

	// The file already exists on this server and belongs to a stranger.
	if err := s.repos.Files.CreateRemoteFile(ctx, &model.File{
		ID: "f-stranger", Hash: "h1", MimeType: "text/plain", Size: 4,
		OriginalName: "secret.txt", UploadedBy: "stranger:localhost:8080",
	}); err != nil {
		t.Fatal(err)
	}

	if _, err := s.SendFederatedMessage(ctx, chat, &FederatedInboundMessage{
		ID: "m1", FromID: "b:remote.test", Text: "look",
		Files: []model.FileInfo{{ID: "f-stranger", MimeType: "text/plain"}},
	}, MaxMessageLen); err != nil {
		t.Fatal(err)
	}

	files, err := s.repos.Messages.GetMessageFiles(ctx, "m1")
	if err != nil {
		t.Fatal(err)
	}

	if len(files) != 0 {
		t.Fatalf("attached %d files, want none: %+v", len(files), files)
	}
}

// A file uploaded by a chat member may still be reused by the peer.

// A file uploaded by a chat member may still be reused by the peer.
func TestSendFederatedMessageReusesAFileOfAMember(t *testing.T) {
	s := newFedTestService(t)
	ctx := context.Background()

	chat := &model.Chat{
		ID: "c1", Members: []string{"a:localhost:8080", "b:remote.test"},
		RemoteServer: "remote.test", CreatedAt: time.Now().UTC(),
	}
	if err := s.repos.Chats.CreateRemoteChat(ctx, chat); err != nil {
		t.Fatal(err)
	}

	if err := s.repos.Files.CreateRemoteFile(ctx, &model.File{
		ID: "f-member", Hash: "h2", MimeType: "text/plain", Size: 4,
		OriginalName: "shared.txt", UploadedBy: "b:remote.test",
	}); err != nil {
		t.Fatal(err)
	}

	if _, err := s.SendFederatedMessage(ctx, chat, &FederatedInboundMessage{
		ID: "m1", FromID: "b:remote.test", Text: "look",
		Files: []model.FileInfo{{ID: "f-member", MimeType: "text/plain"}},
	}, MaxMessageLen); err != nil {
		t.Fatal(err)
	}

	files, err := s.repos.Messages.GetMessageFiles(ctx, "m1")
	if err != nil {
		t.Fatal(err)
	}

	if len(files) != 1 || files[0].ID != "f-member" {
		t.Fatalf("files = %+v, want the member file", files)
	}
}

func TestFederatedChatDTOMarshalsActiveGroupCall(t *testing.T) {
	started := time.Now().UTC()
	dto := FederatedChatDTO{
		ID: "chat-1", Type: "group", CreatedAt: started,
		ActiveGroupCall: &GroupCallView{
			ID: "call-1", ChatID: "chat-1", Room: "chat:chat-1",
			StartedBy: "alice:remote.test", StartedAt: started,
			Status:         model.GroupCallStatusActive,
			ParticipantIDs: []string{"alice:remote.test"},
		},
	}

	raw, err := json.Marshal(dto)
	if err != nil {
		t.Fatal(err)
	}

	var body map[string]json.RawMessage
	if err := json.Unmarshal(raw, &body); err != nil {
		t.Fatal(err)
	}
	callRaw, ok := body["activeGroupCall"]
	if !ok {
		t.Fatalf("activeGroupCall is missing from %s", raw)
	}

	var view GroupCallView
	if err := json.Unmarshal(callRaw, &view); err != nil {
		t.Fatal(err)
	}
	if view.ID != "call-1" || view.ChatID != "chat-1" || view.Status != model.GroupCallStatusActive {
		t.Fatalf("activeGroupCall = %+v", view)
	}
	if !slices.Equal(view.ParticipantIDs, []string{"alice:remote.test"}) {
		t.Fatalf("participant ids = %v", view.ParticipantIDs)
	}
}

func TestFederatedChatDTOOmitsNilActiveGroupCall(t *testing.T) {
	raw, err := json.Marshal(FederatedChatDTO{
		ID: "chat-1", Type: "private", CreatedAt: time.Now().UTC(),
	})
	if err != nil {
		t.Fatal(err)
	}

	var body map[string]json.RawMessage
	if err := json.Unmarshal(raw, &body); err != nil {
		t.Fatal(err)
	}
	if _, ok := body["activeGroupCall"]; ok {
		t.Fatalf("activeGroupCall must be omitted when nil: %s", raw)
	}
}
