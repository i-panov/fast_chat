package config

import (
	"net/url"
	"strings"
)

type CORSConfig struct {
	Origin string `yaml:"origin"`
}

// IsValidCORSOrigin reports whether origin is a usable CORS origin: an
// http(s) URL with a host and no path, query or fragment. "*" is rejected
// here; callers keep it only for backward-compatible tests/dev setups.
func IsValidCORSOrigin(origin string) bool {
	return isValidCORSOrigin(origin)
}

func isValidCORSOrigin(origin string) bool {
	parsed, err := url.Parse(origin)
	if err != nil || !parsed.IsAbs() {
		return false
	}

	if parsed.Scheme != federationSchemeHTTP && parsed.Scheme != federationSchemeHTTPS {
		return false
	}

	if parsed.Host == "" || parsed.User != nil {
		return false
	}

	// A trailing slash never matches the browser's Origin header (which
	// carries no path), so "https://host/" would silently break CORS.
	// Reject it here instead of normalizing: a typo in config must fail
	// loudly at startup, not as mysterious cross-origin errors.
	if parsed.Path != "" {
		return false
	}

	if parsed.RawQuery != "" || parsed.Fragment != "" {
		return false
	}

	if strings.ContainsAny(origin, " \t\r\n") {
		return false
	}

	return true
}
