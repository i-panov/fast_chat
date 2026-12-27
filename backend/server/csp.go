package server

import (
	"net/http"
	"net/url"
	"strings"

	"fast_chat/ratelimit"
)

// contentSecurityPolicy is the policy of the served interface.
//
// The script and the style sources stay on the server: the interface is a
// bundled application, it loads no third-party code. The style attribute is
// allowed because the component library sets inline styles. The map tiles
// come from the OpenStreetMap servers, and blob:/data: cover the object
// URLs of the decrypted attachments and the inline images.
//
// blob: must stay in connect-src: decryption fetches the ciphertext object
// URL (a local blob) before decrypting it, and the waveform reader reads the
// decrypted audio the same way. Without it every encrypted image, video and
// audio failed with "could not load" while a plaintext file download worked.
// media-src is needed for the <video>/<audio> elements that play a decrypted
// blob: without it they fall back to default-src 'self' and stay silent.
//
// The WebAssembly of the crypto library needs its own source: without
// 'wasm-unsafe-eval' the browser refuses to compile the module and the
// client cannot generate the keys of the account.
//
// The tile origin is listed in both img-src and connect-src. The map draws
// the tiles as images, but a request handled by the Service Worker is a
// fetch and is checked against the policy of the worker: with connect-src
// limited to 'self' the tiles were refused and the maps stayed empty.
const mapTileOrigin = "https://*.tile.openstreetmap.org"

const contentSecurityPolicy = "default-src 'self'; " +
	"script-src 'self' 'wasm-unsafe-eval'; " +
	"style-src 'self' 'unsafe-inline'; " +
	"img-src 'self' data: blob: " + mapTileOrigin + "; " +
	"media-src 'self' blob:; " +
	"font-src 'self' data:; " +
	"connect-src 'self' blob: " + mapTileOrigin + "; " +
	"worker-src 'self' blob:; " +
	"manifest-src 'self'; " +
	"object-src 'none'; " +
	"base-uri 'self'; " +
	"form-action 'self'; " +
	"frame-ancestors 'none'"

// contentSecurityPolicyForSources extends connect-src with the validated
// origins the browser has to reach. It is used for the dev CORS origin and
// for the LiveKit WebSocket/HTTP origin, so a remote SFU is not cut off by
// 'self'. Invalid sources are ignored, so a malformed value cannot inject
// into the header.
func contentSecurityPolicyForSources(sources ...string) string {
	var extra strings.Builder
	seen := make(map[string]struct{}, len(sources))

	for _, source := range sources {
		if !validConnectSource(source) {
			continue
		}
		if _, ok := seen[source]; ok {
			continue
		}
		seen[source] = struct{}{}
		extra.WriteString(" ")
		extra.WriteString(source)
	}

	if extra.Len() == 0 {
		return contentSecurityPolicy
	}

	return strings.Replace(contentSecurityPolicy, "connect-src 'self'", "connect-src 'self'"+extra.String(), 1)
}

// validConnectSource accepts an absolute origin with no path, query, fragment
// or credentials. Both HTTP(S) and WebSocket schemes are valid CSP sources.
func validConnectSource(source string) bool {
	parsed, err := url.Parse(source)
	if err != nil || parsed.Host == "" || parsed.User != nil {
		return false
	}
	if parsed.Path != "" && parsed.Path != "/" {
		return false
	}
	if parsed.RawQuery != "" || parsed.Fragment != "" {
		return false
	}

	switch parsed.Scheme {
	case "http", "https", "ws", "wss":
		return true
	default:
		return false
	}
}

// liveKitConnectSources returns the CSP sources of the configured LiveKit
// public URL. The client opens a WebSocket for signalling and may use the
// matching HTTPS origin for its validation request, so both are allowed.
func liveKitConnectSources(rawURL string) []string {
	parsed, err := url.Parse(strings.TrimSpace(rawURL))
	if err != nil || parsed.Host == "" || parsed.User != nil {
		return nil
	}
	if parsed.Path != "" && parsed.Path != "/" {
		return nil
	}
	if parsed.RawQuery != "" || parsed.Fragment != "" {
		return nil
	}

	switch parsed.Scheme {
	case "wss":
		return []string{"wss://" + parsed.Host, "https://" + parsed.Host}
	case "ws":
		return []string{"ws://" + parsed.Host, "http://" + parsed.Host}
	default:
		return nil
	}
}

func securityHeadersMiddleware(ipExtractor *ratelimit.ClientIPExtractor, sources ...string) func(http.Handler) http.Handler {
	csp := contentSecurityPolicyForSources(sources...)

	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("X-Content-Type-Options", "nosniff")
			w.Header().Set("X-Frame-Options", "DENY")
			w.Header().Set("Referrer-Policy", "strict-origin-when-cross-origin")
			w.Header().Set("X-XSS-Protection", "0")
			w.Header().Set("Cross-Origin-Resource-Policy", "same-site")
			w.Header().Set("Content-Security-Policy", csp)
			// (self) keeps getUserMedia() working on our own pages (still with
			// the user's prompt) while () denies it to embedded third-party
			// frames. Geolocation stays () for everyone: the app does not
			// need it.
			w.Header().Set("Permissions-Policy", "geolocation=(self), camera=(self), microphone=(self)")

			// The header is only meaningful on a secure connection. The
			// typical deployment terminates TLS at a reverse proxy, so the
			// scheme is taken from the header of a trusted proxy.
			if requestIsHTTPS(r, ipExtractor) {
				w.Header().Set("Strict-Transport-Security", "max-age=31536000; includeSubDomains")
			}

			next.ServeHTTP(w, r)
		})
	}
}

// requestIsHTTPS reports whether the request reached the server over TLS.
//
// Behind a reverse proxy the TLS connection ends at the proxy and the server
// sees plain HTTP, so the scheme comes from X-Forwarded-Proto. The header is
// only believed when the direct peer is a configured proxy: otherwise a client
// could claim a secure connection it does not have.
func requestIsHTTPS(r *http.Request, ipExtractor *ratelimit.ClientIPExtractor) bool {
	if r.TLS != nil {
		return true
	}

	if !ipExtractor.IsTrustedProxy(r) {
		return false
	}

	proto := r.Header.Get("X-Forwarded-Proto")
	if idx := strings.Index(proto, ","); idx >= 0 {
		proto = proto[:idx]
	}

	return strings.EqualFold(strings.TrimSpace(proto), "https")
}
