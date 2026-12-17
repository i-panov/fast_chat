package config

import (
	"fmt"
	"net/url"
	"strings"
)

type PushConfig struct {
	VAPIDSubject string `yaml:"vapid_subject"`
	KeyPath      string `yaml:"key_path"`
	// NtfyURL is the trusted base URL of an ntfy/Unified Push endpoint.
	// Defaults to the public https://ntfy.sh when omitted.
	NtfyURL string `yaml:"ntfy_url"`
}

// validateEmailAndPush checks the SMTP port and the VAPID subject format.
func validateEmailAndPush(email *EmailConfig, push *PushConfig) error {
	if email.SMTP.Port < 1 || email.SMTP.Port > 65535 {
		return fmt.Errorf("%w: got %d", ErrInvalidSMTPPort, email.SMTP.Port)
	}

	if !isValidVAPIDSubject(push.VAPIDSubject) {
		return fmt.Errorf("%w: got %q", ErrInvalidVAPIDSubject, push.VAPIDSubject)
	}

	if !isValidNtfyURL(push.NtfyURL) {
		return fmt.Errorf("%w: got %q", ErrInvalidPushNtfyURL, push.NtfyURL)
	}

	return nil
}

// isValidVAPIDSubject reports whether the subject is empty (unset) or a
// mailto:/http(s):// URL.
func isValidVAPIDSubject(subject string) bool {
	if subject == "" {
		return true
	}

	return strings.HasPrefix(subject, "mailto:") ||
		strings.HasPrefix(subject, "https://") ||
		strings.HasPrefix(subject, "http://")
}

// isValidNtfyURL reports whether the ntfy base URL is a clean HTTPS URL.
// The push package applies the same normalization before matching
// subscription endpoints under this base.
func isValidNtfyURL(raw string) bool {
	if raw == "" {
		return true
	}
	if strings.TrimSpace(raw) != raw || strings.ContainsAny(raw, " \t\r\n") {
		return false
	}
	parsed, err := url.Parse(raw)
	if err != nil {
		return false
	}
	// HTTP is rejected for the same wire-exposure reason as in the push
	// package: a topic URL is a capability and payloads are private.
	if parsed.Scheme != federationSchemeHTTPS {
		return false
	}
	if parsed.Hostname() == "" || parsed.User != nil || parsed.RawQuery != "" || parsed.Fragment != "" {
		return false
	}
	for segment := range strings.SplitSeq(parsed.Path, "/") {
		if segment == "." || segment == ".." {
			return false
		}
	}
	return true
}
