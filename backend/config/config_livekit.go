package config

import (
	"fmt"
	"log/slog"
	"net"
	"net/url"
	"strconv"
	"strings"
)

// MaxLiveKitParticipants is the product cap for one group call. A larger
// configured value must fail instead of silently promising a call size the
// client and the SFU budget were not designed for.
const MaxLiveKitParticipants = 16

// LiveKitConfig points the backend at the group-calls SFU. The API key and
// secret sign the short-lived join tokens; they never reach the browser.
type LiveKitConfig struct {
	Enabled         bool   `json:"enabled"         yaml:"enabled"`
	URL             string `json:"url"             yaml:"url"`
	APIKey          string `json:"-"               yaml:"api_key"`
	APISecret       string `json:"-"               yaml:"api_secret"`
	MaxParticipants int    `json:"maxParticipants" yaml:"max_participants"`
	// ConnectSrc lists extra CSP connect-src origins for federated group
	// calls hosted by another server (for example the owner's wss:// URL).
	// The local URL is added automatically when Enabled is true.
	ConnectSrc []string `json:"-" yaml:"connect_src"`
}

// LogValue keeps the API key and secret out of structured logs while still
// showing whether group calls are enabled and where the browser connects.
//
//nolint:gocritic // read-only config snapshot; the slice header is cheap to copy.
func (l LiveKitConfig) LogValue() slog.Value {
	return slog.GroupValue(
		slog.Bool("enabled", l.Enabled),
		slog.String("url", l.URL),
		slog.Int("max_participants", l.MaxParticipants),
		slog.String("api_key", "***"),
		slog.String("api_secret", "***"),
	)
}

// applyLiveKitDefaults keeps group calls off unless an operator opts in and
// gives the section a sane participant cap.
func applyLiveKitDefaults(cfg *Config) {
	if cfg.LiveKit.MaxParticipants == 0 {
		cfg.LiveKit.MaxParticipants = MaxLiveKitParticipants
	}
}

// validateLiveKit checks the participant cap always and the server settings
// only when group calls are enabled: a disabled section may keep placeholders,
// but enabling it without a usable SFU must fail at startup instead of on the
// first join attempt.
//
// A public domain marks a production deployment, so plain ws:// is refused
// there: the join token and the media signalling would travel in clear text.
// ws:// stays valid for the local setup without a public domain.
func validateLiveKit(lk *LiveKitConfig, publicDomain string) error {
	if lk.MaxParticipants < 1 || lk.MaxParticipants > MaxLiveKitParticipants {
		return fmt.Errorf("%w: got %d", ErrInvalidLiveKitMaxParticipants, lk.MaxParticipants)
	}

	if !lk.Enabled {
		return nil
	}

	var missing []string

	if lk.URL == "" {
		missing = append(missing, "url")
	}

	if lk.APIKey == "" {
		missing = append(missing, "api_key")
	}

	if lk.APISecret == "" {
		missing = append(missing, "api_secret")
	}

	if len(missing) > 0 {
		return fmt.Errorf("%w: missing %s", ErrIncompleteLiveKitConfig, strings.Join(missing, ", "))
	}

	if isLiveKitPlaceholder(lk.APIKey) || isLiveKitPlaceholder(lk.APISecret) {
		return fmt.Errorf("%w: replace api_key and api_secret with the real pair",
			ErrLiveKitPlaceholderConfig)
	}

	return validateLiveKitURL(lk.URL, publicDomain)
}

// isLiveKitPlaceholder reports whether a credential is still the documentation
// placeholder "<SOMETHING>". An empty value is handled as a missing field, not
// as a placeholder.
func isLiveKitPlaceholder(value string) bool {
	trimmed := strings.TrimSpace(value)

	return len(trimmed) >= 2 && strings.HasPrefix(trimmed, "<") && strings.HasSuffix(trimmed, ">")
}

// isLocalPublicDomain reports a development identity (localhost, 127.0.0.1,
// ::1). It keeps the wss requirement for real deployments without forcing TLS
// on a local e2e stack.
func isLocalPublicDomain(domain string) bool {
	host := domain
	if split, _, err := net.SplitHostPort(domain); err == nil {
		host = split
	}
	host = strings.Trim(host, "[]")

	return host == "localhost" || host == "127.0.0.1" || host == "::1"
}

// validateLiveKitURL accepts only a bare ws:// or wss:// endpoint: no
// credentials, path, query or fragment, and a numeric port in range. The
// browser joins this URL directly, so anything a proxy would have to strip is
// a configuration error.
func validateLiveKitURL(rawURL, publicDomain string) error {
	parsed, err := url.Parse(rawURL)
	if err != nil {
		return fmt.Errorf("%w: got %q", ErrInvalidLiveKitURL, rawURL)
	}

	if parsed.Scheme != "ws" && parsed.Scheme != "wss" {
		return fmt.Errorf("%w: got %q (scheme must be ws or wss)", ErrInvalidLiveKitURL, rawURL)
	}

	if publicDomain != "" && !isLocalPublicDomain(publicDomain) && parsed.Scheme != "wss" {
		return fmt.Errorf("%w: got %q (wss is required when server.public_domain is set)",
			ErrInvalidLiveKitURL, rawURL)
	}

	if parsed.Hostname() == "" {
		return fmt.Errorf("%w: got %q (host is required)", ErrInvalidLiveKitURL, rawURL)
	}

	if parsed.User != nil {
		return fmt.Errorf("%w: got %q (credentials are not allowed)", ErrInvalidLiveKitURL, rawURL)
	}

	if parsed.Path != "" && parsed.Path != "/" {
		return fmt.Errorf("%w: got %q (path is not allowed)", ErrInvalidLiveKitURL, rawURL)
	}

	if parsed.RawQuery != "" || parsed.Fragment != "" {
		return fmt.Errorf("%w: got %q (query and fragment are not allowed)", ErrInvalidLiveKitURL, rawURL)
	}

	if port := parsed.Port(); port != "" {
		number, err := strconv.Atoi(port)
		if err != nil || number < 1 || number > 65535 {
			return fmt.Errorf("%w: got %q (port must be 1..65535)", ErrInvalidLiveKitURL, rawURL)
		}
	}

	return nil
}
