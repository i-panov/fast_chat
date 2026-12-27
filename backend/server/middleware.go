package server

import (
	"bufio"
	"errors"
	"io"
	"log/slog"
	"net"
	"net/http"
	"strings"
	"time"

	"fast_chat/internal/httputil"
	"fast_chat/ratelimit"
	"fast_chat/transport"
)

func corsMiddleware(origin string) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			// The header set is shared with the SSE stream through
			// transport.SetCORSHeaders: one place for both paths. The "*"
			// origin guard (tests/dev) and Vary handling below are unchanged.
			preflight := r.Method == http.MethodOptions
			transport.SetCORSHeaders(w.Header().Set, origin, preflight)
			addVaryOrigin(w)

			if preflight {
				w.WriteHeader(http.StatusNoContent)

				return
			}

			next.ServeHTTP(w, r)
		})
	}
}

// addVaryOrigin marks responses as varying by Origin so shared caches do not
// serve one origin's CORS answer to another.
func addVaryOrigin(w http.ResponseWriter) {
	for _, v := range w.Header().Values("Vary") {
		for part := range strings.SplitSeq(v, ",") {
			if strings.EqualFold(strings.TrimSpace(part), "Origin") {
				return
			}
		}
	}

	w.Header().Add("Vary", "Origin")
}

// rateLimitMiddleware counts every request that reaches it. CORS preflights
// are answered by corsMiddleware before this point, so an OPTIONS never
// spends the general budget; everything else is counted, so an anonymous
// flood cannot bypass the general bucket.
func rateLimitMiddleware(rl *ratelimit.RateLimiter, ipExtractor *ratelimit.ClientIPExtractor) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			ip := ratelimit.StableKey(ipExtractor.ClientIP(r))
			if !rl.Allow(ip) {
				httputil.WriteRateLimited(w, rl.Window())

				return
			}

			next.ServeHTTP(w, r)
		})
	}
}

// sseStreamPath is exempt from the write deadline: an event stream lives for
// hours by design.
const sseStreamPath = "/api/events"

// writeDeadlineMiddleware gives every response except the SSE stream an
// absolute write deadline derived from the upload limit. The server-wide
// WriteTimeout has to stay 0 for the SSE stream, so without a per-response
// deadline a client that opens a file download and stops reading pins the
// goroutine and its descriptor until the process restarts.
func writeDeadlineMiddleware(timeout time.Duration) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if !strings.HasPrefix(r.URL.Path, sseStreamPath) {
				if err := http.NewResponseController(w).SetWriteDeadline(time.Now().Add(timeout)); err != nil {
					slog.Debug("cannot set response write deadline", "path", r.URL.Path, "err", err)
				}
			}

			next.ServeHTTP(w, r)
		})
	}
}

// defaultReadTimeout bounds reading a normal JSON request body. Large upload
// routes get the upload-scaled budget instead; the SSE stream reads no body.
const defaultReadTimeout = 2 * time.Minute

// isLargeUploadPath reports whether the request body scales with uploads.max_file_bytes.
func isLargeUploadPath(path string) bool {
	return path == "/api/files/upload" || path == "/api/bot-api/uploadFile"
}

// readDeadlineMiddleware bounds how long a request body may take to arrive.
// Server.ReadTimeout is zero because the upload budget (tens of minutes) is
// too generous for ordinary JSON routes; this sets the right deadline per
// request. The SSE stream is skipped: it carries no body and its long-lived
// connection must not get a stray read deadline.
func readDeadlineMiddleware(defaultTimeout, uploadTimeout time.Duration) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if strings.HasPrefix(r.URL.Path, sseStreamPath) {
				next.ServeHTTP(w, r)

				return
			}
			timeout := defaultTimeout
			if isLargeUploadPath(r.URL.Path) {
				timeout = uploadTimeout
			}
			if err := http.NewResponseController(w).SetReadDeadline(time.Now().Add(timeout)); err != nil {
				slog.Debug("cannot set request read deadline", "path", r.URL.Path, "err", err)
			}
			next.ServeHTTP(w, r)
		})
	}
}

// errHijackNotSupported is returned when a handler behind requestLogMiddleware
// tries to hijack a connection whose writer cannot be hijacked.
var errHijackNotSupported = errors.New("statusWriter: underlying writer does not support hijacking")

// requestLogMiddleware records method, path, status, duration, and client IP for
// every request. It logs at Info level for success (status < 400) and Warn for
// client/server errors, giving operators a complete traffic trail via slog.
func requestLogMiddleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()

		// Capture the response status without buffering the whole body.
		wrapped := &statusWriter{ResponseWriter: w}
		reqCtx := r.Context()
		defer func() {
			elapsed := time.Since(start)
			id := httputil.GetRequestID(reqCtx)

			level := slog.LevelInfo
			if wrapped.status >= http.StatusBadRequest {
				level = slog.LevelWarn
			}

			slog.LogAttrs(
				reqCtx,
				level,
				"request completed",
				slog.String("method", r.Method),
				slog.String("path", r.URL.Path),
				slog.Int("status", wrapped.status),
				slog.Duration("duration", elapsed),
				slog.String("remote_addr", r.RemoteAddr),
				slog.String("request_id", id),
			)
		}()
		next.ServeHTTP(wrapped, r)
	})
}

// statusWriter intercepts WriteHeader calls so the middleware can read the final
// status code after the handler has finished.
//
// It forwards the optional interfaces of the underlying writer (Flusher,
// Hijacker, Pusher, CloseNotifier, ReaderFrom) so handlers behind the logging
// middleware keep working: without this the SSE stream would fail its
// http.Flusher assertion and hijacked transports (websockets) would break.
type statusWriter struct {
	http.ResponseWriter
	status int
}

func (s *statusWriter) WriteHeader(code int) {
	s.status = code
	s.ResponseWriter.WriteHeader(code)
}

// Write ensures the status defaults to 200 if the handler only wrote a body
// without an explicit WriteHeader — otherwise we'd log status 0.
func (s *statusWriter) Write(payload []byte) (int, error) {
	if s.status == 0 {
		s.status = http.StatusOK
	}

	// Middleware passthrough: the body is produced by downstream handlers (JSON
	// via httputil.WriteJSON or file streaming); this wrapper only forwards
	// bytes so status logging sees them.
	// codeql[go/reflected-xss]
	return s.ResponseWriter.Write(payload)
}

// Flush forwards flush calls to the underlying writer. Without this, handlers
// that type-assert http.Flusher (the SSE stream does) would break behind the
// logging middleware.
func (s *statusWriter) Flush() {
	if s.status == 0 {
		s.status = http.StatusOK
	}

	if f, ok := s.ResponseWriter.(http.Flusher); ok {
		f.Flush()
	}
}

// Hijack forwards websocket-style hijacking to the underlying writer.
func (s *statusWriter) Hijack() (net.Conn, *bufio.ReadWriter, error) {
	if h, ok := s.ResponseWriter.(http.Hijacker); ok {
		return h.Hijack()
	}

	return nil, nil, errHijackNotSupported
}

// Push forwards HTTP/2 server push to the underlying writer.
func (s *statusWriter) Push(target string, opts *http.PushOptions) error {
	if p, ok := s.ResponseWriter.(http.Pusher); ok {
		return p.Push(target, opts)
	}

	return http.ErrNotSupported
}

// CloseNotify forwards client-close notification to the underlying writer.
// The CloseNotifier interface is deprecated in favour of Request.Context,
// but forwarding it is the only way to keep handlers that still assert it
// working behind the logging middleware.
//
//nolint:staticcheck // intentional compat forwarding of a deprecated interface
func (s *statusWriter) CloseNotify() <-chan bool {
	if n, ok := s.ResponseWriter.(http.CloseNotifier); ok {
		return n.CloseNotify()
	}

	return nil
}

// ReadFrom forwards sendfile-style copies to the underlying writer when it
// supports them.
func (s *statusWriter) ReadFrom(src io.Reader) (int64, error) {
	if rf, ok := s.ResponseWriter.(io.ReaderFrom); ok {
		return rf.ReadFrom(src)
	}

	return io.Copy(s.ResponseWriter, src)
}

// Unwrap returns the underlying writer for http.ResponseController.
func (s *statusWriter) Unwrap() http.ResponseWriter {
	return s.ResponseWriter
}
