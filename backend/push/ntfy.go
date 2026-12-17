package push

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"path"
	"strings"
	"time"
)

var errInvalidNtfyURL = errors.New("invalid ntfy URL")

// normalizeNtfyBase validates the configured ntfy base URL and removes a
// trailing slash so endpoint matching has one canonical prefix.
func normalizeNtfyBase(raw string) (*url.URL, error) {
	if raw == "" {
		return nil, errInvalidNtfyURL
	}
	if strings.TrimSpace(raw) != raw || strings.ContainsAny(raw, " \t\r\n") {
		return nil, errInvalidNtfyURL
	}
	parsed, err := url.Parse(raw)
	if err != nil {
		return nil, errInvalidNtfyURL
	}
	parsed.Scheme = strings.ToLower(parsed.Scheme)
	// The endpoint is a bearer topic URL and UnifiedPush payloads can carry
	// private routing data; an HTTP base would expose both on the wire.
	if parsed.Scheme != "https" {
		return nil, errInvalidNtfyURL
	}
	if parsed.Hostname() == "" || parsed.User != nil || parsed.RawQuery != "" || parsed.Fragment != "" {
		return nil, errInvalidNtfyURL
	}
	for segment := range strings.SplitSeq(parsed.Path, "/") {
		if segment == "." || segment == ".." {
			return nil, errInvalidNtfyURL
		}
	}
	parsed.RawQuery = ""
	parsed.Fragment = ""
	parsed.RawPath = ""
	parsed.Path = path.Clean("/" + parsed.Path)
	if parsed.Path == "/" {
		parsed.Path = ""
	}
	parsed.Path = strings.TrimSuffix(parsed.Path, "/")
	return parsed, nil
}

func effectivePort(u *url.URL) string {
	if port := u.Port(); port != "" {
		return port
	}
	if strings.EqualFold(u.Scheme, "https") {
		return "443"
	}
	return "80"
}

func endpointMatchesBase(base, endpoint *url.URL) bool {
	if !strings.EqualFold(base.Scheme, endpoint.Scheme) {
		return false
	}
	if !strings.EqualFold(base.Hostname(), endpoint.Hostname()) {
		return false
	}
	if effectivePort(base) != effectivePort(endpoint) {
		return false
	}
	// ntfy UnifiedPush endpoints carry the `?up=1` marker in the query;
	// keep it on the publish URL but still reject credentials and fragments.
	if endpoint.User != nil || endpoint.Fragment != "" {
		return false
	}
	if base.Path == "" {
		if !strings.HasPrefix(endpoint.Path, "/") {
			return false
		}
	} else if !strings.HasPrefix(endpoint.Path, base.Path+"/") {
		return false
	}
	suffix := strings.TrimPrefix(endpoint.Path, base.Path)
	suffix = strings.TrimPrefix(suffix, "/")
	return suffix != "" && !strings.Contains(suffix, "/") && suffix != "." && suffix != ".."
}

// IsNtfyEndpoint reports whether endpoint is an HTTPS (or configured local
// HTTP) ntfy/Unified Push topic URL under the configured base. The base host
// is the SSRF boundary; only one non-empty topic segment is accepted below it.
// A query marker such as ntfy's `?up=1` is allowed.
func IsNtfyEndpoint(endpoint, ntfyURL string) bool {
	if endpoint == "" || ntfyURL == "" {
		return false
	}
	base, err := normalizeNtfyBase(ntfyURL)
	if err != nil || base == nil {
		return false
	}
	parsed, err := url.Parse(endpoint)
	if err != nil || parsed.Scheme == "" || parsed.Hostname() == "" {
		return false
	}
	return endpointMatchesBase(base, parsed)
}

func (s *Service) isNtfyEndpoint(endpoint string) bool {
	if s.ntfyBase == nil {
		return false
	}
	parsed, err := url.Parse(endpoint)
	if err != nil || parsed.Scheme == "" || parsed.Hostname() == "" {
		return false
	}
	return endpointMatchesBase(s.ntfyBase, parsed)
}

// sendNtfy posts the payload to a UnifiedPush topic endpoint with the
// X-UnifiedPush header. ntfy then delivers the body verbatim (raw bytes) to
// the UnifiedPush distributor instead of interpreting it as a plain-text
// message ("triggered") or requiring its own JSON publish envelope
// ({topic, message, ...}). The client parses the Fast Chat JSON payload.
func (s *Service) sendNtfy(ctx context.Context, payload []byte, endpoint string) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(payload))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Unifiedpush", "1")

	client := s.httpClient
	if client == nil {
		client = &http.Client{Timeout: 10 * time.Second}
	}
	resp, err := client.Do(req)
	if err != nil {
		return err
	}
	defer func() {
		if closeErr := resp.Body.Close(); closeErr != nil {
			slog.Warn("close push response body", "err", closeErr)
		}
	}()
	if _, copyErr := io.Copy(io.Discard, io.LimitReader(resp.Body, 64<<10)); copyErr != nil {
		slog.Warn("drain push response body", "err", copyErr)
	}

	if resp.StatusCode == http.StatusGone || resp.StatusCode == http.StatusNotFound {
		return fmt.Errorf("%w: %d", errSubscriptionExpired, resp.StatusCode)
	}
	if resp.StatusCode >= http.StatusBadRequest {
		return fmt.Errorf("%w: %d", errPushService, resp.StatusCode)
	}
	return nil
}
