package config

import (
	"fmt"
	"strings"
)

type PushConfig struct {
	VAPIDSubject string `yaml:"vapid_subject"`
	KeyPath      string `yaml:"key_path"`
}

// validateEmailAndPush checks the SMTP port and the VAPID subject format.
func validateEmailAndPush(email *EmailConfig, push *PushConfig) error {
	if email.SMTP.Port < 1 || email.SMTP.Port > 65535 {
		return fmt.Errorf("%w: got %d", ErrInvalidSMTPPort, email.SMTP.Port)
	}

	if !isValidVAPIDSubject(push.VAPIDSubject) {
		return fmt.Errorf("%w: got %q", ErrInvalidVAPIDSubject, push.VAPIDSubject)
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
