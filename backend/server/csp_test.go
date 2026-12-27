package server

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"fast_chat/ratelimit"
)

// The map tiles are drawn from the OpenStreetMap servers. They are listed in
// img-src for the page, and in connect-src because a request routed through
// the Service Worker is a fetch checked against the worker policy.
func TestContentSecurityPolicyAllowsMediaAndMapTiles(t *testing.T) {
	handler := securityHeadersMiddleware(
		ratelimit.NewClientIPExtractor([]string{"10.0.0.0/8"}),
		"http://localhost:5173",
	)(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusOK)
	}))

	rec := httptest.NewRecorder()
	req := httptest.NewRequestWithContext(context.Background(), http.MethodGet, "/", http.NoBody)
	handler.ServeHTTP(rec, req)

	csp := rec.Header().Get("Content-Security-Policy")
	for _, directive := range []string{
		"img-src 'self' data: blob: " + mapTileOrigin,
		"media-src 'self' blob:",
		"connect-src 'self' http://localhost:5173 blob: " + mapTileOrigin,
	} {
		if !strings.Contains(csp, directive) {
			t.Errorf("Content-Security-Policy = %q, want %q", csp, directive)
		}
	}

	// The development origin is appended, not substituted: the tile origin
	// must survive the extension.
	if strings.Contains(csp, "connect-src 'self' http://localhost:5173 blob:;") {
		t.Errorf("Content-Security-Policy = %q, tile origin was dropped", csp)
	}
}

// The group-call client opens a WebSocket to the public LiveKit URL. Without
// its origin in connect-src the browser refuses Room.connect before the
// request reaches Caddy or the SFU, and the UI only shows a generic join
// error. HTTP(S) is included too for the SDK's validation request.
func TestContentSecurityPolicyIncludesLiveKit(t *testing.T) {
	sources := append([]string{"https://fastchat.example.com"}, liveKitConnectSources("wss://livekit.example.com")...)
	csp := contentSecurityPolicyForSources(sources...)

	for _, want := range []string{
		"connect-src 'self' https://fastchat.example.com wss://livekit.example.com https://livekit.example.com blob:",
		mapTileOrigin,
	} {
		if !strings.Contains(csp, want) {
			t.Errorf("Content-Security-Policy = %q, want %q", csp, want)
		}
	}
}

func TestCSPIncludesLiveKitSources(t *testing.T) {
	csp := contentSecurityPolicyForSources("https://livekit.example", "wss://livekit.example")
	for _, want := range []string{"https://livekit.example", "wss://livekit.example", "worker-src 'self' blob:"} {
		if !strings.Contains(csp, want) {
			t.Errorf("CSP = %q, want %q", csp, want)
		}
	}
	if got := contentSecurityPolicyForSources("not an origin"); strings.Contains(got, "not an origin") {
		t.Errorf("invalid source must be dropped, got %q", got)
	}
}

// BB6 pin: the server declares which powerful features the served pages
// may use. Camera and microphone stay available to our own pages via (self)
// — group calls use getUserMedia() with the user's prompt — but are denied
// to embedded third-party frames; geolocation is off for everyone.
func TestSecurityHeadersPermissionsPolicy(t *testing.T) {
	handler := securityHeadersMiddleware(
		ratelimit.NewClientIPExtractor([]string{"10.0.0.0/8"}),
	)(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusOK)
	}))

	rec := httptest.NewRecorder()
	req := httptest.NewRequestWithContext(context.Background(), http.MethodGet, "/", http.NoBody)
	handler.ServeHTTP(rec, req)

	policy := rec.Header().Get("Permissions-Policy")
	if policy == "" {
		t.Fatal("missing Permissions-Policy header")
	}

	for _, want := range []string{"camera=(self)", "microphone=(self)", "geolocation=(self)"} {
		if !strings.Contains(policy, want) {
			t.Errorf("Permissions-Policy = %q, want %q", policy, want)
		}
	}
}

func TestLiveKitConnectSources(t *testing.T) {
	cases := []struct {
		name string
		url  string
		want []string
	}{
		{
			name: "secure",
			url:  "wss://livekit.example.com",
			want: []string{"wss://livekit.example.com", "https://livekit.example.com"},
		},
		{
			name: "dev",
			url:  "ws://127.0.0.1:7880",
			want: []string{"ws://127.0.0.1:7880", "http://127.0.0.1:7880"},
		},
		{
			name: "invalid scheme",
			url:  "https://livekit.example.com",
		},
		{
			name: "path is rejected",
			url:  "wss://livekit.example.com/rtc",
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := liveKitConnectSources(tc.url)
			if len(got) != len(tc.want) {
				t.Fatalf("liveKitConnectSources(%q) = %v, want %v", tc.url, got, tc.want)
			}
			for i := range got {
				if got[i] != tc.want[i] {
					t.Errorf("liveKitConnectSources(%q)[%d] = %q, want %q", tc.url, i, got[i], tc.want[i])
				}
			}
		})
	}
}
