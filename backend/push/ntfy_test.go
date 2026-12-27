package push

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"fast_chat/model"
)

func TestIsNtfyEndpoint(t *testing.T) {
	cases := []struct {
		name     string
		endpoint string
		base     string
		want     bool
	}{
		{"standard ntfy.sh", "https://ntfy.sh/topic1", "https://ntfy.sh", true},
		{"topic under base", "https://ntfy.example.com/topic1", "https://ntfy.example.com", true},
		{"trailing slash base", "https://ntfy.example.com/topic1", "https://ntfy.example.com/", true},
		{"base path prefix", "https://ntfy.example.com/push/topic1", "https://ntfy.example.com/push", true},
		{"http configured rejected", "http://127.0.0.1:8080/topic1", "http://127.0.0.1:8080", false},
		{"wrong host", "https://evil.example.com/topic1", "https://ntfy.example.com", false},
		{"lookalike host", "https://ntfy.example.com.evil.test/topic1", "https://ntfy.example.com", false},
		{"wrong scheme", "http://ntfy.example.com/topic1", "https://ntfy.example.com", false},
		{"http base rejected", "http://127.0.0.1:8080/topic1", "http://127.0.0.1:8080", false},
		{"empty topic", "https://ntfy.example.com/", "https://ntfy.example.com", false},
		{"nested path", "https://ntfy.example.com/a/b", "https://ntfy.example.com", false},
		{"unifiedpush query allowed", "https://ntfy.sh/upxie4ASIu77Cs?up=1", "https://ntfy.sh", true},
		{"userinfo rejected", "https://user:pass@ntfy.example.com/topic1", "https://ntfy.example.com", false},
		{"fragment rejected", "https://ntfy.example.com/topic1#x", "https://ntfy.example.com", false},
		{"empty base", "https://ntfy.example.com/topic1", "", false},
		{"invalid base", "https://ntfy.example.com/topic1", "ftp://ntfy.example.com", false},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			if got := IsNtfyEndpoint(c.endpoint, c.base); got != c.want {
				t.Errorf("IsNtfyEndpoint(%q, %q) = %v, want %v", c.endpoint, c.base, got, c.want)
			}
		})
	}
}

func TestNewServiceRejectsInvalidNtfyURL(t *testing.T) {
	_, err := NewService(ServiceOptions{Subject: "mailto:admin@example.com", KeysDir: t.TempDir(), NtfyURL: "ftp://ntfy.example.com"})
	if err == nil {
		t.Fatal("expected invalid ntfy URL error")
	}
}

func TestNtfyDeliveryPostsPayload(t *testing.T) {
	bodyCh := make(chan string, 1)
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			t.Errorf("method = %s, want POST", r.Method)
		}
		if got := r.Header.Get("Content-Type"); got != "application/json" {
			t.Errorf("content-type = %q", got)
		}
		if got := r.Header.Get("X-Unifiedpush"); got != "1" {
			t.Errorf("X-Unifiedpush = %q, want 1", got)
		}
		if r.URL.Path != "/topic1" {
			t.Errorf("path = %q, want /topic1", r.URL.Path)
		}
		raw, err := io.ReadAll(r.Body)
		if err != nil {
			t.Errorf("read body: %v", err)
		}
		bodyCh <- string(raw)
		w.WriteHeader(http.StatusOK)
	}))
	defer server.Close()

	svc, err := NewService(ServiceOptions{Subject: "mailto:admin@example.com", KeysDir: t.TempDir(), NtfyURL: server.URL})
	if err != nil {
		t.Fatalf("NewService: %v", err)
	}
	svc.httpClient = server.Client()
	payload := []byte(`{"title":"Alice","body":"hi"}`)
	done := make(chan struct{})
	go func() {
		defer close(done)
		svc.SendToUser(context.Background(), payload, []model.PushSubscription{{
			Endpoint: server.URL + "/topic1",
		}})
	}()
	select {
	case body := <-bodyCh:
		if body != string(payload) {
			t.Fatalf("body = %q, want %q", body, payload)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("ntfy request did not arrive")
	}
	<-done
}

func TestNtfyDeliveryKeepsUnifiedPushQuery(t *testing.T) {
	queryCh := make(chan string, 1)
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		queryCh <- r.URL.RawQuery
		w.WriteHeader(http.StatusOK)
	}))
	defer server.Close()

	svc, err := NewService(ServiceOptions{Subject: "mailto:admin@example.com", KeysDir: t.TempDir(), NtfyURL: server.URL})
	if err != nil {
		t.Fatalf("NewService: %v", err)
	}
	svc.httpClient = server.Client()
	if err := svc.sendOne(context.Background(), []byte(`{}`), server.URL+"/upTop?up=1", "", "", ""); err != nil {
		t.Fatalf("sendOne: %v", err)
	}
	select {
	case query := <-queryCh:
		if query != "up=1" {
			t.Fatalf("query = %q, want up=1", query)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("ntfy request did not arrive")
	}
}

func TestNtfyExpiredSubscription(t *testing.T) {
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusGone)
	}))
	defer server.Close()

	svc, err := NewService(ServiceOptions{Subject: "mailto:admin@example.com", KeysDir: t.TempDir(), NtfyURL: server.URL})
	if err != nil {
		t.Fatalf("NewService: %v", err)
	}
	svc.httpClient = server.Client()
	err = svc.sendOne(context.Background(), []byte(`{}`), server.URL+"/topic1", "", "", "")
	if !errors.Is(err, errSubscriptionExpired) {
		t.Fatalf("sendOne error = %v, want errSubscriptionExpired", err)
	}
}

// SendToUserSync is the "send test notification" path: it waits for the
// delivery and returns exactly the failing subscriptions, flagging ntfy ones.
func TestSendToUserSyncReportsPerSubscriptionResult(t *testing.T) {
	okServer := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusOK)
	}))
	defer okServer.Close()
	goneServer := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusGone)
	}))
	defer goneServer.Close()

	okSvc, err := NewService(ServiceOptions{Subject: "mailto:admin@example.com", KeysDir: t.TempDir(), NtfyURL: okServer.URL})
	if err != nil {
		t.Fatalf("NewService: %v", err)
	}
	okSvc.httpClient = okServer.Client()

	subs := []model.PushSubscription{
		{Endpoint: okServer.URL + "/topic1?up=1"},
	}
	if results := okSvc.SendToUserSync(context.Background(), []byte(`{}`), subs); len(results) != 0 {
		t.Fatalf("results = %+v, want none for a 200 delivery", results)
	}

	goneSvc, err := NewService(ServiceOptions{Subject: "mailto:admin@example.com", KeysDir: t.TempDir(), NtfyURL: goneServer.URL})
	if err != nil {
		t.Fatalf("NewService: %v", err)
	}
	goneSvc.httpClient = goneServer.Client()

	results := goneSvc.SendToUserSync(context.Background(), []byte(`{}`), []model.PushSubscription{
		{Endpoint: goneServer.URL + "/topic2?up=1"},
	})
	if len(results) != 1 {
		t.Fatalf("results = %+v, want one failure", results)
	}
	if !results[0].Ntfy || !errors.Is(results[0].Err, errSubscriptionExpired) {
		t.Fatalf("result = %+v, want an ntfy expired error", results[0])
	}
}
