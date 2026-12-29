package config

import (
	"errors"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"
)

func writeTestConfig(t *testing.T, content string) string {
	t.Helper()

	dir := t.TempDir()
	path := filepath.Join(dir, "config.yaml")

	if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}

	return path
}

// clearConfigEnv makes a Load test independent of the environment it runs in:
// an ambient FASTCHAT_* variable would otherwise change defaults or turn a
// disabled section on.
func clearConfigEnv(t *testing.T) {
	t.Helper()

	for _, name := range []string{
		"FASTCHAT_HOST",
		"FASTCHAT_PUBLIC_DOMAIN",
		"FASTCHAT_PORT",
		"FASTCHAT_DB_PATH",
		"FASTCHAT_UPLOADS_DIR",
		"FASTCHAT_UPLOADS_MAX_FILE_BYTES",
		"FASTCHAT_UPLOADS_MAX_UNATTACHED_FILE_BYTES",
		"FASTCHAT_PUSH_KEY_PATH",
		"FASTCHAT_FEDERATION_KEY_PATH",
		"FASTCHAT_SEND_CODE_LIMIT",
		"FASTCHAT_VERIFY_CODE_LIMIT",
		"FASTCHAT_REGISTER_LIMIT",
		"FASTCHAT_GENERAL_RATE_LIMIT",
		"FASTCHAT_ADMINS",
		"FASTCHAT_TOKEN_EXPIRY",
		"FASTCHAT_CORS_ORIGIN",
		"FASTCHAT_FEDERATION_SCHEME",
		"FASTCHAT_SMTP_PASSWORD",
		"FASTCHAT_SMTP_PASSWORD_FILE",
		"FASTCHAT_TURN_SECRET",
		"FASTCHAT_TURN_SECRET_FILE",
		liveKitEnabledEnv,
		liveKitURLEnv,
		liveKitAPIKeyEnv,
		liveKitAPISecretEnv,
		liveKitAPISecretFileEnv,
	} {
		t.Setenv(name, "")
	}
}

func clearLiveKitEnv(t *testing.T) {
	t.Helper()

	for _, name := range []string{
		liveKitEnabledEnv,
		liveKitURLEnv,
		liveKitAPIKeyEnv,
		liveKitAPISecretEnv,
		liveKitAPISecretFileEnv,
	} {
		t.Setenv(name, "")
	}
}

const (
	liveKitEnabledEnv        = "FASTCHAT_LIVEKIT_ENABLED"
	liveKitURLEnv            = "FASTCHAT_LIVEKIT_URL"
	liveKitAPIKeyEnv         = "FASTCHAT_LIVEKIT_API_KEY"
	liveKitAPISecretEnv      = "FASTCHAT_LIVEKIT_API_SECRET"
	liveKitAPISecretFileEnv  = "FASTCHAT_LIVEKIT_API_SECRET_FILE"
	baseConfigWithoutLiveKit = `
server:
  host: localhost
  port: 8080
database:
  path: /tmp/test.db
`
)

func TestLoadDefaults(t *testing.T) {
	yaml := `
server:
  host: localhost
  port: 8080
database:
  path: /tmp/test.db
`
	cfg, err := Load(writeTestConfig(t, yaml))
	if err != nil {
		t.Fatal(err)
	}

	if cfg.MessageEditTTL != 300 {
		t.Errorf("expected MessageEditTTL=300, got %d", cfg.MessageEditTTL)
	}
	if cfg.Server.Domain != "localhost:8080" {
		t.Errorf("expected Server.Domain=localhost:8080, got %s", cfg.Server.Domain)
	}
	if cfg.Auth.TokenExpiry != 24*time.Hour {
		t.Errorf("expected TokenExpiry=24h, got %v", cfg.Auth.TokenExpiry)
	}
	if cfg.Auth.MaxSessionsPerUser != 50 {
		t.Errorf("expected MaxSessionsPerUser=50, got %d", cfg.Auth.MaxSessionsPerUser)
	}
	if cfg.RateLimits.General.Limit != 600 {
		t.Errorf("expected General.Limit=600, got %d", cfg.RateLimits.General.Limit)
	}
	if cfg.Uploads.Dir == "" {
		t.Error("expected Uploads.Dir default")
	}
	if cfg.Uploads.MaxFileBytes != DefaultMaxFileBytes {
		t.Errorf("MaxFileBytes = %d, want %d", cfg.Uploads.MaxFileBytes, DefaultMaxFileBytes)
	}
	if cfg.Uploads.MaxUnattachedFileBytes != DefaultMaxUnattachedFileBytes {
		t.Errorf("MaxUnattachedFileBytes = %d, want %d", cfg.Uploads.MaxUnattachedFileBytes, DefaultMaxUnattachedFileBytes)
	}
}

func TestLoadCustom(t *testing.T) {
	yaml := `
server:
  host: example.com
  port: 9090
database:
  path: /tmp/test.db
message_edit_ttl: 600
message_delete_ttl: 120
`
	cfg, err := Load(writeTestConfig(t, yaml))
	if err != nil {
		t.Fatal(err)
	}

	if cfg.MessageEditTTL != 600 {
		t.Errorf("expected MessageEditTTL=600, got %d", cfg.MessageEditTTL)
	}
	if cfg.MessageDeleteTTL != 120 {
		t.Errorf("expected MessageDeleteTTL=120, got %d", cfg.MessageDeleteTTL)
	}
	if cfg.Server.Domain != "example.com:9090" {
		t.Errorf("expected Server.Domain=example.com:9090, got %s", cfg.Server.Domain)
	}
}

func TestLoadExplicitUnlimitedAndForbiddenTTLs(t *testing.T) {
	yaml := `
server:
  host: localhost
  port: 8080
database:
  path: /tmp/test.db
message_edit_ttl: 0
message_delete_ttl: -1
`
	cfg, err := Load(writeTestConfig(t, yaml))
	if err != nil {
		t.Fatal(err)
	}
	if cfg.MessageEditTTL != 0 {
		t.Errorf("MessageEditTTL = %d, want 0 (unlimited)", cfg.MessageEditTTL)
	}
	if cfg.MessageDeleteTTL != -1 {
		t.Errorf("MessageDeleteTTL = %d, want -1 (forbidden)", cfg.MessageDeleteTTL)
	}
}

func TestLoadDefaultPort(t *testing.T) {
	yaml := `
server:
  host: localhost
database:
  path: /tmp/test.db
`
	cfg, err := Load(writeTestConfig(t, yaml))
	if err != nil {
		t.Fatal(err)
	}
	if cfg.Server.Port != 8080 {
		t.Errorf("expected Port=8080, got %d", cfg.Server.Port)
	}
	if cfg.Server.Domain != "localhost:8080" {
		t.Errorf("expected Domain=localhost:8080, got %s", cfg.Server.Domain)
	}
}

func TestLoadMissingPath(t *testing.T) {
	_, err := Load("/nonexistent/config.yaml")
	if err == nil {
		t.Fatal("expected error for missing file")
	}
}

func TestLoadRejectsBadValues(t *testing.T) {
	header := `
server:
  host: localhost
  port: 8080
database:
  path: /tmp/test.db
`
	cases := map[string]string{
		"bad port":                "server:\n  host: localhost\n  port: 99999\ndatabase:\n  path: /tmp/test.db\n",
		"bad scheme":              header + "federation:\n  scheme: ftp\n",
		"bad timeout":             header + "federation:\n  timeout: -5\n",
		"bad rate limit":          header + "rate_limits:\n  general:\n    limit: -1\n",
		"bad token warn":          header + "auth:\n  token_expiry: 5m\n  token_expiry_warning: 10m\n",
		"negative sessions":       header + "auth:\n  max_sessions_per_user: -1\n",
		"bad cors":                header + "cors:\n  origin: 'ftp://evil'\n",
		"bad turn urls":           header + "ice:\n  turn:\n    - urls: []\n",
		"bad vapid":               header + "push:\n  vapid_subject: not-a-url\n",
		"bad ntfy url":            header + "push:\n  ntfy_url: ftp://ntfy.example.com\n",
		"invalid ttl below -1":    header + "message_edit_ttl: -2\n",
		"ttl above max":           header + "message_delete_ttl: 315360001\n",
		"negative upload":         header + "uploads:\n  max_file_bytes: -1\n",
		"upload quota below file": header + "uploads:\n  max_file_bytes: 1000\n  max_unattached_file_bytes: 500\n",
	}

	for name, doc := range cases {
		t.Run(name, func(t *testing.T) {
			if _, err := Load(writeTestConfig(t, doc)); err == nil {
				t.Fatalf("expected error for %s", name)
			}
		})
	}
}

func TestLoadInvalidPortEnvFails(t *testing.T) {
	yaml := `
server:
  host: localhost
  port: 8080
database:
  path: /tmp/test.db
`
	t.Setenv("FASTCHAT_PORT", "not-a-number")

	if _, err := Load(writeTestConfig(t, yaml)); err == nil {
		t.Fatal("expected error for invalid FASTCHAT_PORT, got nil")
	}
}

func TestLoadKeyPathsFromEnv(t *testing.T) {
	yaml := `
server:
  host: localhost
  port: 8080
database:
  path: /tmp/test.db
`
	t.Setenv("FASTCHAT_PUSH_KEY_PATH", "/tmp/test-push-keys")
	t.Setenv("FASTCHAT_FEDERATION_KEY_PATH", "/tmp/test-federation-keys")

	cfg, err := Load(writeTestConfig(t, yaml))
	if err != nil {
		t.Fatal(err)
	}

	if cfg.Push.KeyPath != "/tmp/test-push-keys" {
		t.Errorf("push key path = %q, want /tmp/test-push-keys", cfg.Push.KeyPath)
	}

	if cfg.Federation.KeyPath != "/tmp/test-federation-keys" {
		t.Errorf("federation key path = %q, want /tmp/test-federation-keys", cfg.Federation.KeyPath)
	}
}

func TestLoadSecretFromEnv(t *testing.T) {
	yaml := `
server:
  host: localhost
  port: 8080
database:
  path: /tmp/test.db
email:
  smtp:
    host: smtp.example.com
`
	t.Setenv("FASTCHAT_SMTP_PASSWORD", "s3cret")

	cfg, err := Load(writeTestConfig(t, yaml))
	if err != nil {
		t.Fatal(err)
	}

	if cfg.Email.SMTP.Password != "s3cret" {
		t.Errorf("password = %q, want s3cret", cfg.Email.SMTP.Password)
	}
}

func TestLoadSecretFromFile(t *testing.T) {
	dir := t.TempDir()
	secretPath := dir + "/smtp.pass"

	if err := os.WriteFile(secretPath, []byte("file-secret\n"), 0o600); err != nil {
		t.Fatal(err)
	}

	yaml := `
server:
  host: localhost
  port: 8080
database:
  path: /tmp/test.db
`
	t.Setenv("FASTCHAT_SMTP_PASSWORD_FILE", secretPath)

	cfg, err := Load(writeTestConfig(t, yaml))
	if err != nil {
		t.Fatal(err)
	}

	if cfg.Email.SMTP.Password != "file-secret" {
		t.Errorf("password = %q, want file-secret", cfg.Email.SMTP.Password)
	}
}

func TestLoadSecretFileBadPermsFails(t *testing.T) {
	dir := t.TempDir()
	secretPath := dir + "/smtp.pass"

	if err := os.WriteFile(secretPath, []byte("x"), 0o644); err != nil {
		t.Fatal(err)
	}

	// WriteFile applies the umask, so chmod explicitly to make the test
	// independent of the environment.
	if err := os.Chmod(secretPath, 0o644); err != nil {
		t.Fatal(err)
	}

	yaml := `
server:
  host: localhost
  port: 8080
database:
  path: /tmp/test.db
`
	t.Setenv("FASTCHAT_SMTP_PASSWORD_FILE", secretPath)

	if _, err := Load(writeTestConfig(t, yaml)); err == nil {
		t.Fatal("expected error for world-readable secret file, got nil")
	}
}

func TestLoadResolvesRelativePaths(t *testing.T) {
	dir := t.TempDir()
	path := dir + "/config.yaml"
	content := `
server:
  host: localhost
  port: 8080
database:
  path: ./data/test.db
uploads:
  dir: uploads
push:
  key_path: ./keys
federation:
  key_path: ./fed
`

	if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}

	cfg, err := Load(path)
	if err != nil {
		t.Fatal(err)
	}

	for _, p := range []string{cfg.Database.Path, cfg.Uploads.Dir, cfg.Push.KeyPath, cfg.Federation.KeyPath} {
		if !filepath.IsAbs(p) {
			t.Errorf("path %q is not absolute", p)
		}
	}

	if !filepath.HasPrefix(cfg.Database.Path, dir) {
		t.Errorf("database path %q not anchored at config dir %q", cfg.Database.Path, dir)
	}
}

func TestLoadUploadLimitsFromEnv(t *testing.T) {
	yaml := `
server:
  host: localhost
  port: 8080
database:
  path: /tmp/test.db
`
	t.Setenv("FASTCHAT_UPLOADS_MAX_FILE_BYTES", "3145728")
	t.Setenv("FASTCHAT_UPLOADS_MAX_UNATTACHED_FILE_BYTES", "6291456")

	cfg, err := Load(writeTestConfig(t, yaml))
	if err != nil {
		t.Fatal(err)
	}
	if cfg.Uploads.MaxFileBytes != 3145728 {
		t.Errorf("MaxFileBytes = %d, want 3145728", cfg.Uploads.MaxFileBytes)
	}
	if cfg.Uploads.MaxUnattachedFileBytes != 6291456 {
		t.Errorf("MaxUnattachedFileBytes = %d, want 6291456", cfg.Uploads.MaxUnattachedFileBytes)
	}
}

func TestLoadUploadLimitEnvRejectsInvalid(t *testing.T) {
	yaml := `
server:
  host: localhost
  port: 8080
database:
  path: /tmp/test.db
`
	t.Setenv("FASTCHAT_UPLOADS_MAX_FILE_BYTES", "nope")
	if _, err := Load(writeTestConfig(t, yaml)); !errors.Is(err, ErrInvalidUploadLimit) {
		t.Fatalf("err = %v, want ErrInvalidUploadLimit", err)
	}
}

func TestIsValidCORSOrigin(t *testing.T) {
	for _, ok := range []string{"http://localhost:5173", "https://chat.example.com"} {
		if !IsValidCORSOrigin(ok) {
			t.Errorf("IsValidCORSOrigin(%q) = false, want true", ok)
		}
	}

	for _, bad := range []string{"", "*", "ftp://x", "http://x/path", "http://x?q=1", "not-a-url", "http://", "https://chat.example.com/"} {
		if IsValidCORSOrigin(bad) {
			t.Errorf("IsValidCORSOrigin(%q) = true, want false", bad)
		}
	}
}

func TestLoadPublicDomain(t *testing.T) {
	yaml := `
server:
  host: 127.0.0.1
  port: 8085
  public_domain: fastchat.example.com
database:
  path: /tmp/test.db
`
	cfg, err := Load(writeTestConfig(t, yaml))
	if err != nil {
		t.Fatal(err)
	}

	if cfg.Server.Domain != "fastchat.example.com" {
		t.Errorf("expected Domain=fastchat.example.com, got %s", cfg.Server.Domain)
	}
	if cfg.Server.Host != "127.0.0.1" {
		t.Errorf("expected bind host to stay 127.0.0.1, got %s", cfg.Server.Host)
	}
}

func TestLoadPublicDomainWithPort(t *testing.T) {
	yaml := `
server:
  host: 127.0.0.1
  port: 8085
  public_domain: chat.example.com:8443
database:
  path: /tmp/test.db
`
	cfg, err := Load(writeTestConfig(t, yaml))
	if err != nil {
		t.Fatal(err)
	}

	if cfg.Server.Domain != "chat.example.com:8443" {
		t.Errorf("expected Domain=chat.example.com:8443, got %s", cfg.Server.Domain)
	}
}

func TestLoadWildcardHostRequiresPublicDomain(t *testing.T) {
	yaml := `
server:
  host: 0.0.0.0
  port: 8085
database:
  path: /tmp/test.db
`
	if _, err := Load(writeTestConfig(t, yaml)); !errors.Is(err, ErrPublicDomainRequired) {
		t.Errorf("expected ErrPublicDomainRequired, got %v", err)
	}
}

func TestLoadWildcardHostWithPublicDomain(t *testing.T) {
	yaml := `
server:
  host: 0.0.0.0
  port: 8085
  public_domain: chat.example.com
database:
  path: /tmp/test.db
`
	cfg, err := Load(writeTestConfig(t, yaml))
	if err != nil {
		t.Fatal(err)
	}

	if cfg.Server.Domain != "chat.example.com" {
		t.Errorf("expected Domain=chat.example.com, got %s", cfg.Server.Domain)
	}
}

func TestLoadInvalidPublicDomain(t *testing.T) {
	for _, bad := range []string{
		"https://chat.example.com",
		"chat.example.com/",
		"chat.example.com:0",
		"chat.example.com:70000",
		" chat.example.com",
		"::1",
	} {
		yaml := `
server:
  host: 127.0.0.1
  port: 8085
  public_domain: "` + bad + `"
database:
  path: /tmp/test.db
`
		if _, err := Load(writeTestConfig(t, yaml)); !errors.Is(err, ErrInvalidPublicDomain) {
			t.Errorf("public_domain=%q: expected ErrInvalidPublicDomain, got %v", bad, err)
		}
	}
}

func TestLoadPublicDomainFromEnv(t *testing.T) {
	yaml := `
server:
  host: localhost
  port: 8080
database:
  path: /tmp/test.db
`
	t.Setenv("FASTCHAT_PUBLIC_DOMAIN", "chat.example.org")

	cfg, err := Load(writeTestConfig(t, yaml))
	if err != nil {
		t.Fatal(err)
	}

	if cfg.Server.Domain != "chat.example.org" {
		t.Errorf("expected Domain=chat.example.org from env, got %s", cfg.Server.Domain)
	}
}

func TestLoadTokenExpiryFromEnv(t *testing.T) {
	yaml := `
server:
  host: localhost
  port: 8080
database:
  path: /tmp/test.db
`
	t.Setenv("FASTCHAT_TOKEN_EXPIRY", "168h")

	cfg, err := Load(writeTestConfig(t, yaml))
	if err != nil {
		t.Fatal(err)
	}

	if cfg.Auth.TokenExpiry != 168*time.Hour {
		t.Errorf("expected 168h, got %s", cfg.Auth.TokenExpiry)
	}
}

func TestLoadTokenExpiryFromEnvTrimsSpace(t *testing.T) {
	yaml := `
server:
  host: localhost
  port: 8080
database:
  path: /tmp/test.db
`
	t.Setenv("FASTCHAT_TOKEN_EXPIRY", " 168h ")

	cfg, err := Load(writeTestConfig(t, yaml))
	if err != nil {
		t.Fatal(err)
	}

	if cfg.Auth.TokenExpiry != 168*time.Hour {
		t.Errorf("expected 168h, got %s", cfg.Auth.TokenExpiry)
	}
}

func TestLoadRejectsBadTokenExpiry(t *testing.T) {
	yaml := `
server:
  host: localhost
  port: 8080
database:
  path: /tmp/test.db
`
	t.Setenv("FASTCHAT_TOKEN_EXPIRY", "soon")

	_, err := Load(writeTestConfig(t, yaml))
	if !errors.Is(err, ErrInvalidTokenExpiry) {
		t.Fatalf("expected ErrInvalidTokenExpiry, got %v", err)
	}
	if err == nil || !strings.Contains(err.Error(), "FASTCHAT_TOKEN_EXPIRY") {
		t.Fatalf("error should name FASTCHAT_TOKEN_EXPIRY, got %v", err)
	}
}

func writeSecretFile(t *testing.T, content string) string {
	t.Helper()

	path := filepath.Join(t.TempDir(), "secret")
	if err := os.WriteFile(path, []byte(content), 0o600); err != nil {
		t.Fatal(err)
	}

	if err := os.Chmod(path, 0o600); err != nil {
		t.Fatal(err)
	}

	return path
}

func testLiveKitConfig() LiveKitConfig {
	return LiveKitConfig{
		Enabled:         true,
		URL:             "wss://livekit.example.com",
		APIKey:          "test-key",
		APISecret:       "test-secret",
		MaxParticipants: 16,
	}
}

func TestUploadLimitsRejectOverflowingValues(t *testing.T) {
	base := `
server:
  host: localhost
  port: 8080
database:
  path: /tmp/test.db
`
	tooBig := strconv.FormatInt(MaxUploadLimitBytes+1, 10)
	atCap := strconv.FormatInt(MaxUploadLimitBytes, 10)

	t.Run("yaml max file above cap", func(t *testing.T) {
		yaml := base + "uploads:\n  max_file_bytes: " + tooBig + "\n"
		if _, err := Load(writeTestConfig(t, yaml)); !errors.Is(err, ErrInvalidUploadLimit) {
			t.Fatalf("err = %v, want ErrInvalidUploadLimit", err)
		}
	})

	t.Run("yaml quota above cap", func(t *testing.T) {
		yaml := base + "uploads:\n  max_file_bytes: " + atCap + "\n  max_unattached_file_bytes: " + tooBig + "\n"
		if _, err := Load(writeTestConfig(t, yaml)); !errors.Is(err, ErrInvalidUploadQuota) {
			t.Fatalf("err = %v, want ErrInvalidUploadQuota", err)
		}
	})

	t.Run("env max file above cap", func(t *testing.T) {
		t.Setenv("FASTCHAT_UPLOADS_MAX_FILE_BYTES", tooBig)
		if _, err := Load(writeTestConfig(t, base)); !errors.Is(err, ErrInvalidUploadLimit) {
			t.Fatalf("err = %v, want ErrInvalidUploadLimit", err)
		}
	})

	t.Run("env quota above cap", func(t *testing.T) {
		t.Setenv("FASTCHAT_UPLOADS_MAX_FILE_BYTES", "1024")
		t.Setenv("FASTCHAT_UPLOADS_MAX_UNATTACHED_FILE_BYTES", tooBig)
		if _, err := Load(writeTestConfig(t, base)); !errors.Is(err, ErrInvalidUploadQuota) {
			t.Fatalf("err = %v, want ErrInvalidUploadQuota", err)
		}
	})

	t.Run("cap itself is allowed", func(t *testing.T) {
		yaml := base + "uploads:\n  max_file_bytes: " + atCap + "\n  max_unattached_file_bytes: " + atCap + "\n"
		cfg, err := Load(writeTestConfig(t, yaml))
		if err != nil {
			t.Fatal(err)
		}
		if cfg.Uploads.MaxFileBytes != MaxUploadLimitBytes {
			t.Fatalf("MaxFileBytes = %d, want %d", cfg.Uploads.MaxFileBytes, MaxUploadLimitBytes)
		}
	})
}

func TestTransferTimeoutScalesWithUploadLimit(t *testing.T) {
	if got := TransferTimeout(64 << 20); got < 30*time.Minute {
		t.Fatalf("small upload timeout = %v, want at least 30m", got)
	}
	// A 1 GiB file at 10 Mbps takes ~14m; the budget must exceed it.
	if got := TransferTimeout(1 << 30); got < 15*time.Minute {
		t.Fatalf("1 GiB timeout = %v, want at least 15m", got)
	}
	defaultTimeout := TransferTimeout(DefaultMaxFileBytes)
	largeTimeout := TransferTimeout(MaxUploadLimitBytes)
	if defaultTimeout <= 30*time.Minute {
		t.Fatalf("default timeout = %v, want > 30m for 2 GiB", defaultTimeout)
	}
	if largeTimeout <= defaultTimeout {
		t.Fatalf("timeout did not scale: max=%v default=%v", largeTimeout, defaultTimeout)
	}
}

func TestLoadNtfyURLDefaultAndOverride(t *testing.T) {
	base := `
server:
  host: localhost
  port: 8080
database:
  path: /tmp/test.db
`
	cfg, err := Load(writeTestConfig(t, base))
	if err != nil {
		t.Fatal(err)
	}
	if cfg.Push.NtfyURL != "https://ntfy.sh" {
		t.Fatalf("default ntfy_url = %q, want https://ntfy.sh", cfg.Push.NtfyURL)
	}

	cfg, err = Load(writeTestConfig(t, base+`push:
  ntfy_url: https://ntfy.internal.example
`))
	if err != nil {
		t.Fatal(err)
	}
	if cfg.Push.NtfyURL != "https://ntfy.internal.example" {
		t.Fatalf("override ntfy_url = %q", cfg.Push.NtfyURL)
	}
}
