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
)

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
