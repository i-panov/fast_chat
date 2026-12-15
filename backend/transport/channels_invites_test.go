package transport

import (
	"context"
	"encoding/json"
	"net/http"
	"testing"
	"time"

	"fast_chat/model"
	"fast_chat/service"
)

func TestRevokeInviteEndpointDisablesTheLink(t *testing.T) {
	st := newTestStore(t)
	cfg := testAPIConfig()
	svc := service.New(st, cfg, newTestHub(), nil)
	api := newTestAPI(newTestMux())
	api.UseMiddleware(AuthMiddleware(st))
	RegisterChats(api, svc, nil, cfg)

	ctx := context.Background()
	owner, err := st.CreateUser(ctx, "owner@test.local", "owner", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	subscriber, err := st.CreateUser(ctx, "sub@test.local", "sub", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	chat, err := st.CreateChannel(ctx, "News", owner.ID, "", service.ChannelModeServer, "news")
	if err != nil {
		t.Fatal(err)
	}
	invite, err := svc.CreateInvite(ctx, owner.ID, chat.ID, nil, nil)
	if err != nil {
		t.Fatal(err)
	}

	revoke := doJSON(t, api, owner.Token, http.MethodDelete, "/api/chats/"+chat.ID+"/invites/"+invite.Token, "")
	if revoke.Code != http.StatusOK {
		t.Fatalf("revoke status = %d: %s", revoke.Code, revoke.Body.String())
	}
	var revokeBody struct {
		Status string `json:"status"`
	}
	if err := json.Unmarshal(revoke.Body.Bytes(), &revokeBody); err != nil {
		t.Fatal(err)
	}
	if revokeBody.Status != "ok" {
		t.Fatalf("revoke body = %+v, want status ok", revokeBody)
	}

	list := doJSON(t, api, owner.Token, http.MethodGet, "/api/chats/"+chat.ID+"/invites", "")
	if list.Code != http.StatusOK {
		t.Fatalf("list status = %d: %s", list.Code, list.Body.String())
	}
	var listBody struct {
		Invites []model.ChatInvite `json:"invites"`
	}
	if err := json.Unmarshal(list.Body.Bytes(), &listBody); err != nil {
		t.Fatal(err)
	}
	if len(listBody.Invites) != 1 || listBody.Invites[0].Token != invite.Token ||
		listBody.Invites[0].RevokedAt == nil {

		t.Fatalf("invites after revoke = %+v", listBody.Invites)
	}

	preview := doJSON(t, api, subscriber.Token, http.MethodGet, "/api/invites/"+invite.Token, "")
	if preview.Code != http.StatusGone {
		t.Fatalf("preview status = %d, want 410: %s", preview.Code, preview.Body.String())
	}
	join := doJSON(t, api, subscriber.Token, http.MethodPost, "/api/invites/"+invite.Token, "")
	if join.Code != http.StatusGone {
		t.Fatalf("join status = %d, want 410: %s", join.Code, join.Body.String())
	}
}
