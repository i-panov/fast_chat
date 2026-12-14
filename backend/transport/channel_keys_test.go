package transport

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"testing"
	"time"

	"fast_chat/service"
)

func testKeyB64(fill byte, size int) string {
	return base64.RawURLEncoding.EncodeToString(bytes.Repeat([]byte{fill}, size))
}

func TestChannelKeyRoutes(t *testing.T) {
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
	chat, err := st.CreateChannel(ctx, "Secret", owner.ID, "", service.ChannelModeE2EE, "")
	if err != nil {
		t.Fatal(err)
	}
	if err := st.AddChatMember(ctx, chat.ID, subscriber.ID, 0); err != nil {
		t.Fatal(err)
	}

	body, err := json.Marshal(map[string]any{
		"version":              1,
		"signPublicKey":        testKeyB64(1, 32),
		"boxPublicKey":         testKeyB64(2, 32),
		"publisherKey":         testKeyB64(3, 32),
		"publisherIdentityKey": testKeyB64(4, 32),
		"publisherIdentitySig": testKeyB64(5, 64),
		"envelopes": []map[string]any{{
			"keyId": owner.ID, "keyVersion": 1, "box": testKeyB64(6, 80),
		}},
	})
	if err != nil {
		t.Fatal(err)
	}
	put := doJSON(t, api, owner.Token, http.MethodPut, "/api/chats/"+chat.ID+"/channel-keys", string(body))
	if put.Code != http.StatusOK {
		t.Fatalf("put channel key = %d: %s", put.Code, put.Body.String())
	}

	ownerList := doJSON(t, api, owner.Token, http.MethodGet, "/api/chats/"+chat.ID+"/channel-keys", "")
	if ownerList.Code != http.StatusOK {
		t.Fatalf("owner list = %d: %s", ownerList.Code, ownerList.Body.String())
	}
	var ownerBody struct {
		Keys []service.ChannelKeyView `json:"keys"`
	}
	if err := json.Unmarshal(ownerList.Body.Bytes(), &ownerBody); err != nil {
		t.Fatal(err)
	}
	if len(ownerBody.Keys) != 1 || len(ownerBody.Keys[0].Envelopes) != 1 {
		t.Fatalf("owner key body = %+v", ownerBody.Keys)
	}

	subList := doJSON(t, api, subscriber.Token, http.MethodGet, "/api/chats/"+chat.ID+"/channel-keys", "")
	if subList.Code != http.StatusOK {
		t.Fatalf("subscriber list = %d: %s", subList.Code, subList.Body.String())
	}
	var subBody struct {
		Keys []service.ChannelKeyView `json:"keys"`
	}
	if err := json.Unmarshal(subList.Body.Bytes(), &subBody); err != nil {
		t.Fatal(err)
	}
	if len(subBody.Keys) != 1 || len(subBody.Keys[0].Envelopes) != 0 {
		t.Fatalf("subscriber key body = %+v", subBody.Keys)
	}

	// A subscriber cannot publish and a stale version is a 409 with a code.
	subPut := doJSON(t, api, subscriber.Token, http.MethodPut, "/api/chats/"+chat.ID+"/channel-keys", string(body))
	if subPut.Code != http.StatusForbidden {
		t.Fatalf("subscriber put = %d: %s", subPut.Code, subPut.Body.String())
	}
	stale := doJSON(t, api, owner.Token, http.MethodPut, "/api/chats/"+chat.ID+"/channel-keys", string(body))
	if stale.Code != http.StatusConflict || errorCode(t, stale.Body.Bytes()) != "channel-key-stale" {
		t.Fatalf("stale put = %d: %s", stale.Code, stale.Body.String())
	}
}
