package config

import (
	"fmt"
	"time"
)

type AuthConfig struct {
	TokenExpiry        time.Duration `yaml:"token_expiry"`
	TokenExpiryWarning time.Duration `yaml:"token_expiry_warning"`
	// MaxSessionsPerUser caps the active devices of one account. The oldest
	// sessions above the cap are revoked on login. Zero means the default 50;
	// a negative value is invalid and unlimited is not supported.
	MaxSessionsPerUser int `yaml:"max_sessions_per_user"`
}

type RateLimitsConfig struct {
	SendCode   RateLimitConfig `yaml:"send_code"`
	VerifyCode RateLimitConfig `yaml:"verify_code"`
	Register   RateLimitConfig `yaml:"register"`
	General    RateLimitConfig `yaml:"general"`
}

type RateLimitConfig struct {
	Limit  int           `yaml:"limit"`
	Window time.Duration `yaml:"window"`
}

// setRateLimitDefaults fills one limiter entry without touching explicitly
// configured values.
func setRateLimitDefaults(rl *RateLimitConfig, limit int, window time.Duration) {
	if rl.Limit == 0 {
		rl.Limit = limit
	}

	if rl.Window == 0 {
		rl.Window = window
	}
}

// validateAuth checks the session token lifetime and its warning window.
func validateAuth(auth *AuthConfig) error {
	if auth.TokenExpiry <= 0 {
		return fmt.Errorf("%w: got %v", ErrInvalidTokenExpiry, auth.TokenExpiry)
	}

	if auth.TokenExpiryWarning <= 0 {
		return fmt.Errorf("%w: got %v", ErrInvalidTokenWarning, auth.TokenExpiryWarning)
	}

	if auth.TokenExpiryWarning >= auth.TokenExpiry {
		return fmt.Errorf(
			"%w: warning %v vs expiry %v",
			ErrTokenWarningTooLarge, auth.TokenExpiryWarning, auth.TokenExpiry,
		)
	}

	if auth.MaxSessionsPerUser < 0 {
		return fmt.Errorf("%w: got %d", ErrInvalidMaxSessions, auth.MaxSessionsPerUser)
	}

	return nil
}

// validateRateLimits checks every limiter entry.
func validateRateLimits(rls *RateLimitsConfig) error {
	for name, entry := range map[string]RateLimitConfig{
		"general":     rls.General,
		"send_code":   rls.SendCode,
		"verify_code": rls.VerifyCode,
		"register":    rls.Register,
	} {
		if entry.Limit <= 0 || entry.Window <= 0 {
			return fmt.Errorf("%w: %s got %d/%v", ErrInvalidRateLimit, name, entry.Limit, entry.Window)
		}
	}

	return nil
}
