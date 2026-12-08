package config

import (
	"bytes"
	"encoding/json"
	"errors"
	"log/slog"
	"os"
	"path/filepath"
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
		"bad port":          "server:\n  host: localhost\n  port: 99999\ndatabase:\n  path: /tmp/test.db\n",
		"bad scheme":        header + "federation:\n  scheme: ftp\n",
		"bad timeout":       header + "federation:\n  timeout: -5\n",
		"bad rate limit":    header + "rate_limits:\n  general:\n    limit: -1\n",
		"bad token warn":    header + "auth:\n  token_expiry: 5m\n  token_expiry_warning: 10m\n",
		"negative sessions": header + "auth:\n  max_sessions_per_user: -1\n",
		"bad cors":          header + "cors:\n  origin: 'ftp://evil'\n",
		"bad turn urls":     header + "ice:\n  turn:\n    - urls: []\n",
		"bad vapid":         header + "push:\n  vapid_subject: not-a-url\n",
		"negative ttl":      header + "message_edit_ttl: -1\n",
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

func TestLoadRejectsNonPositiveTokenExpiry(t *testing.T) {
	yaml := `
server:
  host: localhost
  port: 8080
database:
  path: /tmp/test.db
`
	for _, value := range []string{"0s", "-1h"} {
		t.Run(value, func(t *testing.T) {
			t.Setenv("FASTCHAT_TOKEN_EXPIRY", value)
			if _, err := Load(writeTestConfig(t, yaml)); !errors.Is(err, ErrInvalidTokenExpiry) {
				t.Fatalf("expected ErrInvalidTokenExpiry, got %v", err)
			}
		})
	}
}

func TestLoadRejectsBadServerHost(t *testing.T) {
	cases := map[string]string{
		"scheme":       "https://example.com",
		"path":         "example.com/path",
		"trailing pad": "localhost ",
		"host:port":    "127.0.0.1:8080",
		"garbage v6":   "[::1",
	}

	for name, host := range cases {
		t.Run(name, func(t *testing.T) {
			yaml := `
server:
  host: "` + host + `"
  port: 8085
  public_domain: chat.example.com
database:
  path: /tmp/test.db
`
			if _, err := Load(writeTestConfig(t, yaml)); !errors.Is(err, ErrInvalidServerHost) {
				t.Errorf("host=%q: expected ErrInvalidServerHost, got %v", host, err)
			}
		})
	}
}

func TestLoadBracketedIPv6Host(t *testing.T) {
	yaml := `
server:
  host: "[::1]"
  port: 8085
  public_domain: chat.example.com
database:
  path: /tmp/test.db
`
	cfg, err := Load(writeTestConfig(t, yaml))
	if err != nil {
		t.Fatal(err)
	}

	if cfg.Server.Host != "::1" {
		t.Errorf("expected brackets stripped from bind host, got %q", cfg.Server.Host)
	}
	if cfg.Server.Domain != "chat.example.com" {
		t.Errorf("expected Domain=chat.example.com, got %q", cfg.Server.Domain)
	}
}

func TestLoadWildcardIPv6RequiresPublicDomain(t *testing.T) {
	for _, host := range []string{"::", "[::]", "0:0:0:0:0:0:0:0"} {
		yaml := `
server:
  host: "` + host + `"
  port: 8085
database:
  path: /tmp/test.db
`
		if _, err := Load(writeTestConfig(t, yaml)); !errors.Is(err, ErrPublicDomainRequired) {
			t.Errorf("host=%q: expected ErrPublicDomainRequired, got %v", host, err)
		}
	}
}

func TestLoadRejectsWildcardPublicDomain(t *testing.T) {
	for _, domain := range []string{"0.0.0.0", "0.0.0.0:8080", "::", "[::]:443"} {
		yaml := `
server:
  host: 127.0.0.1
  port: 8085
  public_domain: "` + domain + `"
database:
  path: /tmp/test.db
`
		if _, err := Load(writeTestConfig(t, yaml)); !errors.Is(err, ErrInvalidPublicDomain) {
			t.Errorf("public_domain=%q: expected ErrInvalidPublicDomain, got %v", domain, err)
		}
	}
}

func TestLoadNormalizesPublicDomain(t *testing.T) {
	cases := map[string]string{
		"EXAMPLE.com.":         "example.com",
		"Chat.Example.COM":     "chat.example.com",
		"chat.example.com:443": "chat.example.com:443",
		"[2001:db8::1]:443":    "[2001:db8::1]:443",
	}

	for in, want := range cases {
		yaml := `
server:
  host: 127.0.0.1
  port: 8085
  public_domain: "` + in + `"
database:
  path: /tmp/test.db
`
		cfg, err := Load(writeTestConfig(t, yaml))
		if err != nil {
			t.Fatalf("public_domain=%q: %v", in, err)
		}

		if cfg.Server.Domain != want {
			t.Errorf("public_domain=%q: Domain=%q, want %q", in, cfg.Server.Domain, want)
		}
	}
}

func TestLoadRejectsBadPublicDomainSuffix(t *testing.T) {
	for _, domain := range []string{"chat.example.com:", "chat.example.com?x=1", "chat#example.com"} {
		yaml := `
server:
  host: 127.0.0.1
  port: 8085
  public_domain: "` + domain + `"
database:
  path: /tmp/test.db
`
		if _, err := Load(writeTestConfig(t, yaml)); !errors.Is(err, ErrInvalidPublicDomain) {
			t.Errorf("public_domain=%q: expected ErrInvalidPublicDomain, got %v", domain, err)
		}
	}
}

func TestLoadValidatesHostFromEnv(t *testing.T) {
	yaml := `
server:
  host: localhost
  port: 8085
  public_domain: chat.example.com
database:
  path: /tmp/test.db
`
	t.Setenv("FASTCHAT_HOST", "https://example.com")

	if _, err := Load(writeTestConfig(t, yaml)); !errors.Is(err, ErrInvalidServerHost) {
		t.Errorf("expected ErrInvalidServerHost from env, got %v", err)
	}
}

func TestLoadTrimsDomainFromEnv(t *testing.T) {
	yaml := `
server:
  host: localhost
  port: 8085
database:
  path: /tmp/test.db
`
	t.Setenv("FASTCHAT_PUBLIC_DOMAIN", "  chat.example.org\n")

	cfg, err := Load(writeTestConfig(t, yaml))
	if err != nil {
		t.Fatal(err)
	}

	if cfg.Server.Domain != "chat.example.org" {
		t.Errorf("expected trimmed Domain=chat.example.org, got %q", cfg.Server.Domain)
	}
}

// A production config must not silently accept the unsafe federation
// switches: plain http lets an MITM impersonate any peer.
func TestLoadRejectsUnsafeFederationOnAPublicDomain(t *testing.T) {
	cases := []struct {
		name string
		yaml string
		want bool
	}{
		{
			name: "http with a public domain",
			yaml: `
server:
  host: localhost
  port: 8080
  public_domain: chat.example.com
database:
  path: /tmp/test.db
federation:
  scheme: http
`,
			want: true,
		},
		{
			name: "private addresses with a public domain",
			yaml: `
server:
  host: localhost
  port: 8080
  public_domain: chat.example.com
database:
  path: /tmp/test.db
federation:
  allow_private_addresses: true
`,
			want: true,
		},
		{
			name: "http for the local setup",
			yaml: `
server:
  host: localhost
  port: 8080
database:
  path: /tmp/test.db
federation:
  scheme: http
`,
			want: false,
		},
		{
			name: "https with a public domain",
			yaml: `
server:
  host: localhost
  port: 8080
  public_domain: chat.example.com
database:
  path: /tmp/test.db
federation:
  scheme: https
`,
			want: false,
		},
	}

	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			_, err := Load(writeTestConfig(t, c.yaml))
			if c.want && !errors.Is(err, ErrUnsafeFederation) {
				t.Fatalf("error = %v, want ErrUnsafeFederation", err)
			}
			if !c.want && err != nil {
				t.Fatalf("unexpected error: %v", err)
			}
		})
	}
}

// A public domain marks a production deployment: a CORS wildcard lets any
// site read the public endpoints, so it must fail closed like debug_mode.

// A public domain marks a production deployment: a CORS wildcard lets any
// site read the public endpoints, so it must fail closed like debug_mode.
func TestLoadRejectsUnsafeCorsWildcardOnAPublicDomain(t *testing.T) {
	cases := []struct {
		name string
		yaml string
		want bool
	}{
		{
			name: "wildcard with a public domain",
			yaml: `
server:
  host: localhost
  port: 8080
  public_domain: chat.example.com
database:
  path: /tmp/test.db
cors:
  origin: '*'
`,
			want: true,
		},
		{
			name: "wildcard without a public domain",
			yaml: `
server:
  host: localhost
  port: 8080
database:
  path: /tmp/test.db
cors:
  origin: '*'
`,
			want: false,
		},
		{
			name: "exact origin with a public domain",
			yaml: `
server:
  host: localhost
  port: 8080
  public_domain: chat.example.com
database:
  path: /tmp/test.db
cors:
  origin: https://chat.example.com
`,
			want: false,
		},
		{
			name: "padded wildcard with a public domain",
			yaml: `
server:
  host: localhost
  port: 8080
  public_domain: chat.example.com
database:
  path: /tmp/test.db
cors:
  origin: '* '
`,
			want: true,
		},
	}

	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			clearConfigEnv(t)
			_, err := Load(writeTestConfig(t, c.yaml))
			if c.want && !errors.Is(err, ErrUnsafeCorsWildcard) {
				t.Fatalf("error = %v, want ErrUnsafeCorsWildcard", err)
			}
			if c.want && errors.Is(err, ErrInvalidCORSOrigin) {
				t.Fatalf("error = %v, must be ErrUnsafeCorsWildcard, not ErrInvalidCORSOrigin", err)
			}
			if !c.want && err != nil {
				t.Fatalf("unexpected error: %v", err)
			}
		})
	}
}

// A public domain marks a production deployment: static TURN credentials
// never expire and reach every authorized client, so they must fail closed
// unless the TURN REST API secret is configured.

// A public domain marks a production deployment: static TURN credentials
// never expire and reach every authorized client, so they must fail closed
// unless the TURN REST API secret is configured.
func TestLoadRejectsStaticTurnOnAPublicDomain(t *testing.T) {
	cases := []struct {
		name string
		yaml string
		want bool
		env  string
	}{
		{
			name: "static credentials with a public domain",
			yaml: `
server:
  host: localhost
  port: 8080
  public_domain: chat.example.com
database:
  path: /tmp/test.db
ice:
  turn:
    - urls:
        - "turn:turn.example.com:3480?transport=udp"
      username: "fastchat"
      credential: "static-secret"
`,
			want: true,
		},
		{
			name: "REST secret with a public domain",
			yaml: `
server:
  host: localhost
  port: 8080
  public_domain: chat.example.com
database:
  path: /tmp/test.db
ice:
  turn:
    - urls:
        - "turn:turn.example.com:3480?transport=udp"
      secret: "rest-secret"
`,
			want: false,
		},
		{
			name: "static credentials without a public domain",
			yaml: `
server:
  host: localhost
  port: 8080
database:
  path: /tmp/test.db
ice:
  turn:
    - urls:
        - "turn:turn.example.com:3480?transport=udp"
      username: "fastchat"
      credential: "static-secret"
`,
			want: false,
		},
		{
			name: "whitespace REST secret with static credentials and a public domain",
			yaml: `
server:
  host: localhost
  port: 8080
  public_domain: chat.example.com
database:
  path: /tmp/test.db
ice:
  turn:
    - urls:
        - "turn:turn.example.com:3480?transport=udp"
      secret: "   "
      username: "fastchat"
      credential: "static-secret"
`,
			want: true,
		},
		{
			name: "username-only credentials with a public domain",
			yaml: `
server:
  host: localhost
  port: 8080
  public_domain: chat.example.com
database:
  path: /tmp/test.db
ice:
  turn:
    - urls:
        - "turn:turn.example.com:3480?transport=udp"
      username: "fastchat"
`,
			want: true,
		},
		{
			name: "static credentials with a public domain but env REST secret",
			yaml: `
server:
  host: localhost
  port: 8080
  public_domain: chat.example.com
database:
  path: /tmp/test.db
ice:
  turn:
    - urls:
        - "turn:turn.example.com:3480?transport=udp"
      username: "fastchat"
      credential: "static-secret"
`,
			want: false,
			env:  "env-rest-secret",
		},
	}

	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			clearConfigEnv(t)
			if c.env != "" {
				t.Setenv("FASTCHAT_TURN_SECRET", c.env)
			}
			_, err := Load(writeTestConfig(t, c.yaml))
			if c.want && !errors.Is(err, ErrStaticTurnWithPublicDomain) {
				t.Fatalf("error = %v, want ErrStaticTurnWithPublicDomain", err)
			}
			if !c.want && err != nil {
				t.Fatalf("unexpected error: %v", err)
			}
		})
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

func TestLiveKitConfigDefaultsAndValidation(t *testing.T) {
	clearConfigEnv(t)

	cfg, err := Load(writeTestConfig(t, baseConfigWithoutLiveKit))
	if err != nil {
		t.Fatal(err)
	}

	if cfg.LiveKit.Enabled {
		t.Fatal("livekit must be off by default")
	}

	if cfg.LiveKit.MaxParticipants != 16 {
		t.Fatalf("max participants = %d, want 16", cfg.LiveKit.MaxParticipants)
	}

	if err := validateLiveKit(&cfg.LiveKit, ""); err != nil {
		t.Fatalf("disabled livekit section must validate: %v", err)
	}

	cfg.LiveKit.Enabled = true

	if err := validateLiveKit(&cfg.LiveKit, ""); !errors.Is(err, ErrIncompleteLiveKitConfig) {
		t.Fatalf("error = %v, want ErrIncompleteLiveKitConfig", err)
	}
}

func TestLiveKitIncompleteConfigListsMissingFields(t *testing.T) {
	err := validateLiveKit(&LiveKitConfig{Enabled: true, MaxParticipants: 16}, "")
	if !errors.Is(err, ErrIncompleteLiveKitConfig) {
		t.Fatalf("error = %v, want ErrIncompleteLiveKitConfig", err)
	}

	for _, field := range []string{"url", "api_key", "api_secret"} {
		if !strings.Contains(err.Error(), field) {
			t.Errorf("error %q does not name the missing %s", err, field)
		}
	}

	if !strings.Contains(err.Error(), "missing url, api_key, api_secret") {
		t.Errorf("error %q does not list every missing field", err)
	}

	// A present field must not be reported as missing, and its value must
	// never appear in the error.
	err = validateLiveKit(&LiveKitConfig{
		Enabled:         true,
		URL:             "wss://livekit.example.com",
		APISecret:       "must-not-leak",
		MaxParticipants: 16,
	}, "")
	if !errors.Is(err, ErrIncompleteLiveKitConfig) {
		t.Fatalf("error = %v, want ErrIncompleteLiveKitConfig", err)
	}

	if strings.Contains(err.Error(), "must-not-leak") {
		t.Fatalf("error leaks the API secret: %v", err)
	}

	if strings.Contains(err.Error(), "missing url") || strings.Contains(err.Error(), "missing api_secret") {
		t.Fatalf("error reports a present field as missing: %v", err)
	}
}

func TestLiveKitParticipantBounds(t *testing.T) {
	cases := []struct {
		name    string
		in      int
		want    int
		wantErr error
	}{
		{name: "negative", in: -1, want: -1, wantErr: ErrInvalidLiveKitMaxParticipants},
		{name: "zero means default", in: 0, want: 16},
		{name: "one", in: 1, want: 1},
		{name: "max", in: 16, want: 16},
		{name: "above max", in: 17, want: 17, wantErr: ErrInvalidLiveKitMaxParticipants},
	}

	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			cfg := Config{}
			cfg.LiveKit.MaxParticipants = c.in

			applyLiveKitDefaults(&cfg)

			if cfg.LiveKit.MaxParticipants != c.want {
				t.Fatalf("max participants = %d, want %d", cfg.LiveKit.MaxParticipants, c.want)
			}

			err := validateLiveKit(&cfg.LiveKit, "")
			if c.wantErr == nil && err != nil {
				t.Fatalf("unexpected error: %v", err)
			}

			if c.wantErr != nil && !errors.Is(err, c.wantErr) {
				t.Fatalf("error = %v, want %v", err, c.wantErr)
			}
		})
	}
}

func TestLiveKitSchemeRequiresWSSWithPublicDomain(t *testing.T) {
	lk := testLiveKitConfig()
	lk.URL = "ws://127.0.0.1:7880"

	if err := validateLiveKit(&lk, ""); err != nil {
		t.Fatalf("ws:// must be accepted without a public domain: %v", err)
	}

	if err := validateLiveKit(&lk, "chat.example.com"); !errors.Is(err, ErrInvalidLiveKitURL) {
		t.Fatalf("error = %v, want ErrInvalidLiveKitURL for ws:// with a public domain", err)
	}

	lk.URL = "wss://livekit.example.com"

	if err := validateLiveKit(&lk, "chat.example.com"); err != nil {
		t.Fatalf("wss:// must be accepted with a public domain: %v", err)
	}
}

func TestLiveKitURLRejectsUnsupportedParts(t *testing.T) {
	valid := []string{
		"wss://livekit.example.com",
		"wss://livekit.example.com/",
		"ws://127.0.0.1:7880",
		"wss://[::1]:7880",
	}
	for _, rawURL := range valid {
		lk := testLiveKitConfig()
		lk.URL = rawURL

		if err := validateLiveKit(&lk, ""); err != nil {
			t.Errorf("URL %q: unexpected error: %v", rawURL, err)
		}
	}

	invalid := []string{
		"https://livekit.example.com",
		"ws://",
		"ws:///room",
		"ws://:7880",
		"ws://user:pass@livekit.example.com",
		"wss://livekit.example.com/room",
		"wss://livekit.example.com/?room=1",
		"wss://livekit.example.com/#fragment",
		"wss://livekit.example.com:0",
		"wss://livekit.example.com:65536",
		"wss://livekit.example.com:not-a-port",
	}
	for _, rawURL := range invalid {
		lk := testLiveKitConfig()
		lk.URL = rawURL

		if err := validateLiveKit(&lk, ""); !errors.Is(err, ErrInvalidLiveKitURL) {
			t.Errorf("URL %q: error = %v, want ErrInvalidLiveKitURL", rawURL, err)
		}
	}
}

func TestLoadLiveKitConfig(t *testing.T) {
	clearLiveKitEnv(t)

	cfg, err := Load(writeTestConfig(t, `
server:
  host: localhost
  port: 8080
database:
  path: /tmp/test.db
livekit:
  enabled: true
  url: wss://livekit.example.com
  api_key: test-key
  api_secret: test-secret
`))
	if err != nil {
		t.Fatal(err)
	}

	if !cfg.LiveKit.Enabled {
		t.Fatal("livekit is disabled, want enabled")
	}

	if cfg.LiveKit.URL != "wss://livekit.example.com" || cfg.LiveKit.APIKey != "test-key" || cfg.LiveKit.APISecret != "test-secret" {
		t.Fatalf("livekit config not loaded: %+v", cfg.LiveKit)
	}

	if cfg.LiveKit.MaxParticipants != 16 {
		t.Fatalf("max participants = %d, want 16", cfg.LiveKit.MaxParticipants)
	}
}

func TestLoadRejectsBadLiveKitConfig(t *testing.T) {
	clearLiveKitEnv(t)

	header := baseConfigWithoutLiveKit
	cases := map[string]struct {
		doc  string
		want error
	}{
		"missing credentials": {
			doc:  header + "livekit:\n  enabled: true\n  url: wss://livekit.example.com\n",
			want: ErrIncompleteLiveKitConfig,
		},
		"http url": {
			doc: header + "livekit:\n  enabled: true\n  url: https://livekit.example.com\n" +
				"  api_key: test-key\n  api_secret: test-secret\n",
			want: ErrInvalidLiveKitURL,
		},
		"ws url with a public domain": {
			doc: `
server:
  host: localhost
  port: 8080
  public_domain: chat.example.com
database:
  path: /tmp/test.db
livekit:
  enabled: true
  url: ws://livekit.example.com
  api_key: test-key
  api_secret: test-secret
`,
			want: ErrInvalidLiveKitURL,
		},
		"too many participants": {
			doc: header + "livekit:\n  enabled: true\n  url: wss://livekit.example.com\n" +
				"  api_key: test-key\n  api_secret: test-secret\n  max_participants: 17\n",
			want: ErrInvalidLiveKitMaxParticipants,
		},
	}

	for name, c := range cases {
		t.Run(name, func(t *testing.T) {
			if _, err := Load(writeTestConfig(t, c.doc)); !errors.Is(err, c.want) {
				t.Fatalf("error = %v, want %v", err, c.want)
			}
		})
	}
}

func TestLoadLiveKitRejectsPlaceholdersWhenEnabled(t *testing.T) {
	clearLiveKitEnv(t)

	cases := map[string]string{
		"placeholder key": `
server:
  host: localhost
  port: 8080
database:
  path: /tmp/test.db
livekit:
  enabled: true
  url: wss://livekit.example.com
  api_key: "<LIVEKIT_API_KEY>"
  api_secret: real-secret
`,
		"placeholder secret": `
server:
  host: localhost
  port: 8080
database:
  path: /tmp/test.db
livekit:
  enabled: true
  url: wss://livekit.example.com
  api_key: real-key
  api_secret: "<LIVEKIT_API_SECRET>"
`,
		"padded placeholder": `
server:
  host: localhost
  port: 8080
database:
  path: /tmp/test.db
livekit:
  enabled: true
  url: wss://livekit.example.com
  api_key: "  <LIVEKIT_API_KEY>  "
  api_secret: real-secret
`,
	}

	for name, doc := range cases {
		t.Run(name, func(t *testing.T) {
			if _, err := Load(writeTestConfig(t, doc)); !errors.Is(err, ErrLiveKitPlaceholderConfig) {
				t.Fatalf("error = %v, want ErrLiveKitPlaceholderConfig", err)
			}
		})
	}
}

func TestLoadDisabledLiveKitAcceptsPlaceholders(t *testing.T) {
	clearLiveKitEnv(t)

	cfg, err := Load(writeTestConfig(t, `
server:
  host: localhost
  port: 8080
database:
  path: /tmp/test.db
livekit:
  enabled: false
  url: "wss://livekit.example.com"
  api_key: "<LIVEKIT_API_KEY>"
  api_secret: "<LIVEKIT_API_SECRET>"
`))
	if err != nil {
		t.Fatal(err)
	}

	if cfg.LiveKit.Enabled {
		t.Fatal("livekit is enabled, want disabled")
	}
}

// The livekit section must be configurable from the environment in the Docker
// setup: the API secret stays in the local compose override and never has to
// be written into the mounted config file.
func TestLoadLiveKitFromEnv(t *testing.T) {
	clearLiveKitEnv(t)

	t.Setenv(liveKitEnabledEnv, "true")
	t.Setenv(liveKitURLEnv, "wss://env.example.com")
	t.Setenv(liveKitAPIKeyEnv, "env-key")
	t.Setenv(liveKitAPISecretEnv, "env-secret")

	cfg, err := Load(writeTestConfig(t, `
server:
  host: localhost
  port: 8080
database:
  path: /tmp/test.db
livekit:
  enabled: false
  url: wss://yaml.example.com
  api_key: yaml-key
  api_secret: yaml-secret
`))
	if err != nil {
		t.Fatal(err)
	}

	if !cfg.LiveKit.Enabled {
		t.Fatal("livekit is disabled, want enabled")
	}

	if cfg.LiveKit.URL != "wss://env.example.com" || cfg.LiveKit.APIKey != "env-key" || cfg.LiveKit.APISecret != "env-secret" {
		t.Fatalf("env did not override livekit config: %+v", cfg.LiveKit)
	}
}

func TestLoadLiveKitEnabledEnvFalseTurnsSectionOff(t *testing.T) {
	clearLiveKitEnv(t)

	t.Setenv(liveKitEnabledEnv, "false")

	cfg, err := Load(writeTestConfig(t, `
server:
  host: localhost
  port: 8080
database:
  path: /tmp/test.db
livekit:
  enabled: true
  url: wss://livekit.example.com
  api_key: test-key
  api_secret: test-secret
`))
	if err != nil {
		t.Fatal(err)
	}

	if cfg.LiveKit.Enabled {
		t.Fatal("livekit is enabled, want FASTCHAT_LIVEKIT_ENABLED=false to turn it off")
	}
}

func TestLoadLiveKitSecretFromFile(t *testing.T) {
	clearLiveKitEnv(t)

	secretPath := writeSecretFile(t, "file-secret\n")

	t.Setenv(liveKitEnabledEnv, "true")
	t.Setenv(liveKitURLEnv, "wss://livekit.example.com")
	t.Setenv(liveKitAPIKeyEnv, "test-key")
	t.Setenv(liveKitAPISecretFileEnv, secretPath)

	cfg, err := Load(writeTestConfig(t, baseConfigWithoutLiveKit))
	if err != nil {
		t.Fatal(err)
	}

	if cfg.LiveKit.APISecret != "file-secret" {
		t.Fatalf("api secret = %q, want file-secret", cfg.LiveKit.APISecret)
	}
}

func TestLoadLiveKitSecretFileWinsOverPlainEnv(t *testing.T) {
	clearLiveKitEnv(t)

	secretPath := writeSecretFile(t, "file-secret\n")

	t.Setenv(liveKitEnabledEnv, "true")
	t.Setenv(liveKitURLEnv, "wss://livekit.example.com")
	t.Setenv(liveKitAPIKeyEnv, "test-key")
	t.Setenv(liveKitAPISecretEnv, "plain-secret")
	t.Setenv(liveKitAPISecretFileEnv, secretPath)

	cfg, err := Load(writeTestConfig(t, baseConfigWithoutLiveKit))
	if err != nil {
		t.Fatal(err)
	}

	if cfg.LiveKit.APISecret != "file-secret" {
		t.Fatalf("api secret = %q, want the file value", cfg.LiveKit.APISecret)
	}
}

// A configured secret file is authoritative: an empty file must fail startup
// instead of silently falling back to the plain env or the YAML value.
func TestLoadLiveKitEmptySecretFileFails(t *testing.T) {
	clearLiveKitEnv(t)

	secretPath := writeSecretFile(t, " \n\t ")

	t.Setenv(liveKitEnabledEnv, "true")
	t.Setenv(liveKitURLEnv, "wss://livekit.example.com")
	t.Setenv(liveKitAPIKeyEnv, "test-key")
	t.Setenv(liveKitAPISecretEnv, "plain-secret")
	t.Setenv(liveKitAPISecretFileEnv, secretPath)

	_, err := Load(writeTestConfig(t, `
server:
  host: localhost
  port: 8080
database:
  path: /tmp/test.db
livekit:
  enabled: true
  url: wss://livekit.example.com
  api_key: test-key
  api_secret: yaml-secret
`))
	if !errors.Is(err, ErrSecretFileEmpty) {
		t.Fatalf("error = %v, want ErrSecretFileEmpty", err)
	}

	if strings.Contains(err.Error(), "plain-secret") || strings.Contains(err.Error(), "yaml-secret") {
		t.Fatalf("error leaked a fallback secret: %v", err)
	}
}

func TestLoadLiveKitMissingSecretFileFails(t *testing.T) {
	clearLiveKitEnv(t)

	t.Setenv(liveKitAPISecretFileEnv, filepath.Join(t.TempDir(), "missing"))

	_, err := Load(writeTestConfig(t, baseConfigWithoutLiveKit))
	if !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("error = %v, want a not-exist error", err)
	}
}

func TestLoadLiveKitOversizedSecretFileFails(t *testing.T) {
	clearLiveKitEnv(t)

	secretPath := writeSecretFile(t, strings.Repeat("x", maxSecretFileBytes+1))

	t.Setenv(liveKitAPISecretFileEnv, secretPath)

	_, err := Load(writeTestConfig(t, baseConfigWithoutLiveKit))
	if !errors.Is(err, ErrSecretFileTooLarge) {
		t.Fatalf("error = %v, want ErrSecretFileTooLarge", err)
	}
}

func TestLoadLiveKitSecretFileBadPermsFails(t *testing.T) {
	clearLiveKitEnv(t)

	secretPath := filepath.Join(t.TempDir(), "livekit.secret")
	if err := os.WriteFile(secretPath, []byte("file-secret"), 0o644); err != nil {
		t.Fatal(err)
	}

	// WriteFile applies the umask, so chmod explicitly to make the test
	// independent of the environment.
	if err := os.Chmod(secretPath, 0o644); err != nil {
		t.Fatal(err)
	}

	t.Setenv(liveKitAPISecretFileEnv, secretPath)

	_, err := Load(writeTestConfig(t, baseConfigWithoutLiveKit))
	if !errors.Is(err, ErrSecretFilePermissive) {
		t.Fatalf("error = %v, want ErrSecretFilePermissive", err)
	}

	if !strings.Contains(err.Error(), "must not be accessible by group or other") {
		t.Fatalf("permissions error does not explain the rule: %v", err)
	}
}

func TestLoadLiveKitInvalidEnabledEnvFails(t *testing.T) {
	clearLiveKitEnv(t)

	t.Setenv(liveKitEnabledEnv, "sometimes")

	if _, err := Load(writeTestConfig(t, baseConfigWithoutLiveKit)); !errors.Is(err, ErrInvalidLiveKitEnabled) {
		t.Fatalf("error = %v, want ErrInvalidLiveKitEnabled", err)
	}
}

func TestLiveKitSecretsAreNotSerialized(t *testing.T) {
	cfg := Config{
		LiveKit: LiveKitConfig{
			Enabled:         true,
			URL:             "wss://livekit.example.com",
			APIKey:          "json-api-key-marker",
			APISecret:       "json-api-secret-marker",
			MaxParticipants: 16,
		},
	}

	data, err := json.Marshal(cfg) //nolint:musttag // Config is not an API payload; the test proves its secret fields stay out
	if err != nil {
		t.Fatal(err)
	}

	for _, secret := range []string{"json-api-key-marker", "json-api-secret-marker"} {
		if strings.Contains(string(data), secret) {
			t.Errorf("json.Marshal leaked %q: %s", secret, data)
		}
	}
}

func TestLiveKitLogValueMasksSecrets(t *testing.T) {
	var buf bytes.Buffer

	logger := slog.New(slog.NewTextHandler(&buf, nil))
	logger.Info("livekit",
		"config",
		LiveKitConfig{
			Enabled:         true,
			URL:             "wss://livekit.example.com",
			APIKey:          "log-key-marker",
			APISecret:       "log-secret-marker",
			MaxParticipants: 16,
		},
	)

	out := buf.String()
	for _, secret := range []string{"log-key-marker", "log-secret-marker"} {
		if strings.Contains(out, secret) {
			t.Errorf("log leaked %q: %s", secret, out)
		}
	}

	for _, want := range []string{
		"enabled=true",
		"url=wss://livekit.example.com",
		"max_participants=16",
		"api_key=***",
		"api_secret=***",
	} {
		if !strings.Contains(out, want) {
			t.Errorf("log %q does not contain %q", out, want)
		}
	}
}

// The shipped examples must stay loadable as-is: they are copied to the real
// configuration before the placeholders are edited.
func TestLoadExampleConfigs(t *testing.T) {
	clearConfigEnv(t)

	for _, name := range []string{"prod.yaml.example", "docker.prod.yaml.example"} {
		t.Run(name, func(t *testing.T) {
			path := filepath.Join("..", "..", "config", name)
			if _, err := Load(path); err != nil {
				t.Fatalf("Load(%s): %v", path, err)
			}
		})
	}
}

// The federation key path must have a default: an empty one made the process
// die with a cryptic mkdir error.
func TestLoadDefaultsFederationKeyPath(t *testing.T) {
	cfg, err := Load(writeTestConfig(t, `
server:
  host: localhost
  port: 8080
database:
  path: /tmp/test.db
`))
	if err != nil {
		t.Fatal(err)
	}

	if cfg.Federation.KeyPath == "" {
		t.Fatal("federation.key_path is empty, want the default")
	}
}

func TestValidateLiveKitURLLocalDomainAllowsWS(t *testing.T) {
	cases := []struct {
		domain string
		url    string
		ok     bool
	}{
		{domain: "localhost:8082", url: "ws://localhost:7880", ok: true},
		{domain: "127.0.0.1:8082", url: "ws://localhost:7880", ok: true},
		{domain: "example.com", url: "ws://livekit.example.com", ok: false},
		{domain: "example.com", url: "wss://livekit.example.com", ok: true},
	}

	for _, c := range cases {
		err := validateLiveKitURL(c.url, c.domain)
		if c.ok && err != nil {
			t.Errorf("%s with %s: %v", c.url, c.domain, err)
		}
		if !c.ok && !errors.Is(err, ErrInvalidLiveKitURL) {
			t.Errorf("%s with %s: error = %v", c.url, c.domain, err)
		}
	}
}
