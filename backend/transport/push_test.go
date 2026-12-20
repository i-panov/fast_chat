package transport

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestTestPushRequiresAuth(t *testing.T) {
	ts := newDomainTestServer(t)

	rec := httptest.NewRecorder()
	ts.Handler.ServeHTTP(rec, httptest.NewRequestWithContext(t.Context(), http.MethodPost, "/api/push/test", nil))
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("status = %d, want 401: %s", rec.Code, rec.Body.String())
	}
}

func TestTestPushWithoutSubscriptionsReportsZero(t *testing.T) {
	ts := newDomainTestServer(t)
	alice := createTestUser(t, ts.Store)

	rec := httptest.NewRecorder()
	ts.Handler.ServeHTTP(rec, bearerReq(t, http.MethodPost, "/api/push/test", alice.Token, ""))
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d: %s", rec.Code, rec.Body.String())
	}

	body := decodeBody(t, rec)
	if body["subscriptions"] != float64(0) || body["delivered"] != float64(0) {
		t.Fatalf("body = %v, want 0 subscriptions and 0 delivered", body)
	}
}
