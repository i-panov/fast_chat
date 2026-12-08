package config

import (
	"errors"
	"testing"
)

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
