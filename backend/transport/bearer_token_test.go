package transport

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
)

// TestBearerTokenValue pins the strict extraction semantics: the auth
// middleware (auth.go) is the reference — TrimSpace after TrimPrefix, so
// "Bearer  x" (extra spaces) still authenticates. All call sites
// (transport.go rate limiting, auth.go middleware, bots.go bot tokens) must
// share this helper instead of drifting between TrimPrefix-only and
// TrimSpace(TrimPrefix) variants.
func TestBearerTokenValue(t *testing.T) {
	cases := []struct {
		name   string
		header string
		want   string
	}{
		{"empty", "", ""},
		{"plain", "Bearer abc123", "abc123"},
		{"double space tolerated", "Bearer  abc123", "abc123"},
		{"trailing space trimmed", "Bearer abc123 ", "abc123"},
		{"bare scheme", "Bearer ", ""},
		{"spaces only", "Bearer   ", ""},
		// The scheme is case-sensitive (auth.go HasPrefix "Bearer "): a
		// lowercase scheme is not a credential and must pass through
		// untouched so the caller's scheme check rejects it.
		{"lowercase scheme untouched", "bearer abc123", "bearer abc123"},
		{"other scheme untouched", "Basic abc123", "Basic abc123"},
		{"bare token untouched", "abc123", "abc123"},
	}

	for _, c := range cases {
		if got := bearerTokenValue(c.header); got != c.want {
			t.Errorf("%s: bearerTokenValue(%q) = %q, want %q", c.name, c.header, got, c.want)
		}
	}
}

// TestBearerTokenRequestUsesStrictValue ensures the *http.Request wrapper
// used by rate limiting applies the same strict extraction: "Bearer  x"
// must yield "x", not " x" (the old TrimPrefix-only drift produced a
// different rate-limit bucket for the same credential).
func TestBearerTokenRequestUsesStrictValue(t *testing.T) {
	req := httptest.NewRequestWithContext(context.Background(), http.MethodGet, "/api/bot-api/x", http.NoBody)
	req.Header.Set("Authorization", "Bearer  abc123")

	if got := bearerToken(req); got != "abc123" {
		t.Errorf("bearerToken double-space = %q, want %q", got, "abc123")
	}
}
