// Package config provides configuration loading from YAML files.
package config

import (
	"bytes"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"gopkg.in/yaml.v3"
)

var (
	ErrDatabasePathRequired          = errors.New("database.path is required")
	ErrServerHostRequired            = errors.New("server.host is required")
	ErrInvalidServerHost             = errors.New("server.host must be a bind address without scheme or path")
	ErrInvalidPublicDomain           = errors.New("server.public_domain must be host[:port] without scheme or path")
	ErrPublicDomainRequired          = errors.New("server.public_domain is required when server.host is a wildcard address")
	ErrInvalidPort                   = errors.New("server.port must be 1..65535")
	ErrInvalidTTL                    = errors.New("message edit/delete TTL must be -1 (forbidden), 0 (unlimited) or positive seconds")
	ErrInvalidFedScheme              = errors.New("federation.scheme must be http or https")
	ErrInvalidFedTimeout             = errors.New("federation.timeout must be 1..300 seconds")
	ErrInvalidSMTPPort               = errors.New("email.smtp.port must be 1..65535")
	ErrInvalidTokenExpiry            = errors.New("auth.token_expiry must be > 0")
	ErrInvalidTokenWarning           = errors.New("auth.token_expiry_warning must be > 0")
	ErrTokenWarningTooLarge          = errors.New("auth.token_expiry_warning must be less than auth.token_expiry")
	ErrInvalidMaxSessions            = errors.New("auth.max_sessions_per_user must be >= 0 (0 means the default 50)")
	ErrInvalidRateLimit              = errors.New("rate_limits entry must have limit > 0 and window > 0")
	ErrInvalidVAPIDSubject           = errors.New("push.vapid_subject must be a mailto: or http(s):// URL")
	ErrInvalidPushNtfyURL            = errors.New("push.ntfy_url must be an http(s) URL")
	ErrInvalidTURNConfig             = errors.New("ice.turn entry must list at least one non-empty url")
	ErrIncompleteLiveKitConfig       = errors.New("livekit.enabled requires url, api_key and api_secret")
	ErrInvalidLiveKitURL             = errors.New("livekit.url must be a ws:// or wss:// URL")
	ErrInvalidLiveKitMaxParticipants = errors.New("livekit.max_participants must be 1..16")
	ErrInvalidLiveKitEnabled         = errors.New("FASTCHAT_LIVEKIT_ENABLED must be true or false")
	ErrLiveKitPlaceholderConfig      = errors.New("livekit.api_key/api_secret still contain <...> placeholders")
	ErrInvalidCORSOrigin             = errors.New("cors.origin must be an http(s)://host[:port] origin or empty")
	ErrInvalidUploadLimit            = errors.New("uploads.max_file_bytes/FASTCHAT_UPLOADS_MAX_FILE_BYTES must be > 0")
	ErrInvalidUploadQuota            = errors.New(
		"uploads.max_unattached_file_bytes/" +
			"FASTCHAT_UPLOADS_MAX_UNATTACHED_FILE_BYTES must be > 0 and >= uploads.max_file_bytes",
	)
	ErrUnsafeDebugEmail           = errors.New("email.debug_mode must be off when server.public_domain is set")
	ErrUnsafeCorsWildcard         = errors.New("cors.origin must not be \"*\" when server.public_domain is set (set the exact frontend origin)")
	ErrStaticTurnWithPublicDomain = errors.New(
		"ice.turn must use a REST secret instead of static credentials " +
			"when server.public_domain is set (set ice.turn[].secret or FASTCHAT_TURN_SECRET)",
	)
	ErrUnsafeFederation = errors.New(
		"insecure federation settings (http scheme or private addresses) " +
			"are not allowed when server.public_domain is set",
	)
	ErrSecretNotRegular     = errors.New("secret file must be a regular file")
	ErrSecretFilePermissive = errors.New("secret file must not be accessible by group or other")
	ErrSecretFileEmpty      = errors.New("secret file is empty")
	ErrSecretFileTooLarge   = errors.New("secret file must not exceed 64 KiB")
)

// federationSchemeHTTPS is the default and only production scheme for
// federation traffic.
const (
	federationSchemeHTTP  = "http"
	federationSchemeHTTPS = "https"
	defaultNtfyPushURL    = "https://ntfy.sh"
)

// maxSecretFileBytes caps a secret file read. The file is read through a
// limit, so a misconfigured path to a large file fails instead of loading it.
const maxSecretFileBytes = 64 * 1024

const (
	// DefaultMessageEditTTL is used when the setting is present neither in
	// the database nor in the config file (seconds).
	DefaultMessageEditTTL = 300
	// DefaultMessageDeleteTTL is the deletion-window fallback (seconds).
	DefaultMessageDeleteTTL = 300
	// MaxMessageTTLSeconds bounds the setting so time.Duration arithmetic
	// and the JSON wire format stay safely representable (10 years).
	MaxMessageTTLSeconds = 10 * 365 * 24 * 60 * 60
	// DefaultMaxFileBytes is the default per-upload limit (2 GiB).
	DefaultMaxFileBytes int64 = 2 << 30
	// DefaultMaxUnattachedFileBytes is the default quota for files of one
	// account that are not attached to a message yet (4 GiB, always at least
	// the per-file limit).
	DefaultMaxUnattachedFileBytes int64 = 4 << 30
	// DefaultMaxUserStorageBytes is the default total storage quota per
	// account (attached or not); it bounds filling the disk through chats.
	DefaultMaxUserStorageBytes int64 = 8 << 30
	// MaxUploadLimitBytes bounds configured upload limits (1 TiB) so adding
	// multipart/encryption/federation overheads and limit+1 in the staging
	// reader can never overflow int64.
	MaxUploadLimitBytes int64 = 1 << 40
	// MinTransferThroughputBytesPerSecond is the sustained throughput floor a
	// configured upload limit is expected to complete at before transfer
	// timeouts cut it off (1 MiB/s covers a 2 GiB file over 10 Mbps).
	MinTransferThroughputBytesPerSecond int64 = 1 << 20
	// minTransferTimeout keeps ordinary small requests on the original 30m
	// budget even when the upload limit is small.
	minTransferTimeout = 30 * time.Minute
)

// TransferTimeout returns the read/write/stream budget for transfers up to
// MaxFileBytes plaintext bytes. It grows with the configured upload limit so
// large files are not aborted by fixed deadlines, including the FCFILE01
// chunk framing and multipart overhead.
func TransferTimeout(maxFileBytes int64) time.Duration {
	if maxFileBytes < 0 {
		maxFileBytes = 0
	}
	// FCFILE01 adds 20 bytes per 4 MiB chunk plus magic; keep 16 MiB of
	// slack for chunk framing and multipart headers.
	transferBytes := maxFileBytes + (maxFileBytes/(4<<20))*20 + (16 << 20)
	seconds := transferBytes / MinTransferThroughputBytesPerSecond
	timeout := time.Duration(seconds) * time.Second
	if timeout < minTransferTimeout {
		return minTransferTimeout
	}
	return timeout
}

// ValidMessageTTL reports whether a configured or administrator-supplied TTL
// is meaningful: -1 forbids the action, 0 means no time limit, and a
// positive value is the window in seconds.
func ValidMessageTTL(ttl int) bool {
	return ttl == -1 || (ttl >= 0 && ttl <= MaxMessageTTLSeconds)
}

type Config struct {
	MessageEditTTL   int              `yaml:"message_edit_ttl"`
	MessageDeleteTTL int              `yaml:"message_delete_ttl"`
	Server           ServerConfig     `yaml:"server"`
	Database         DatabaseConfig   `yaml:"database"`
	Uploads          UploadsConfig    `yaml:"uploads"`
	CORS             CORSConfig       `yaml:"cors"`
	Federation       FederationConfig `yaml:"federation"`
	Email            EmailConfig      `yaml:"email"`
	Push             PushConfig       `yaml:"push"`
	Auth             AuthConfig       `yaml:"auth"`
	RateLimits       RateLimitsConfig `yaml:"rate_limits"`
	ICE              ICEConfig        `yaml:"ice"`
	LiveKit          LiveKitConfig    `yaml:"livekit"` //nolint:tagliatelle // the section name is fixed by the spec
}

// splitList parses a comma-separated environment value, dropping empty
// entries so "alice,,bob," means two names.
func splitList(value string) []string {
	parts := strings.Split(value, ",")
	out := make([]string, 0, len(parts))
	for _, part := range parts {
		if trimmed := strings.TrimSpace(part); trimmed != "" {
			out = append(out, trimmed)
		}
	}

	return out
}

// applyTokenExpiryEnv applies FASTCHAT_TOKEN_EXPIRY, used by the e2e harness
// to keep the test sessions outside the refresh window.
func applyTokenExpiryEnv(cfg *Config) error {
	raw := strings.TrimSpace(os.Getenv("FASTCHAT_TOKEN_EXPIRY"))
	if raw == "" {
		return nil
	}
	expiry, err := time.ParseDuration(raw)
	if err != nil || expiry <= 0 {
		return fmt.Errorf("%w: FASTCHAT_TOKEN_EXPIRY=%q", ErrInvalidTokenExpiry, raw)
	}
	cfg.Auth.TokenExpiry = expiry

	return nil
}

// applyEnvOverrides applies the environment variables on top of the values
// read from the file. The variables exist so a second local instance can run
// from the same configuration file: the port, the database and the uploads
// directory have to differ, and the domain follows from the port.
//
// FASTCHAT_HOST is the bind address (not the identity); FASTCHAT_PUBLIC_DOMAIN
// overrides the identity when the bind address is not reachable from outside.
//
// Secrets never come from YAML alone: FASTCHAT_SMTP_PASSWORD (or
// FASTCHAT_SMTP_PASSWORD_FILE) overrides smtp.password, and
// FASTCHAT_TURN_SECRET (or FASTCHAT_TURN_SECRET_FILE) overrides the secret of
// every configured TURN server. A *_FILE value is a path to a file holding
// the secret (mode 0600); it wins over the plain variable when both are set.
//
// The LiveKit section follows the same rule: FASTCHAT_LIVEKIT_URL,
// FASTCHAT_LIVEKIT_API_KEY and FASTCHAT_LIVEKIT_API_SECRET (or
// FASTCHAT_LIVEKIT_API_SECRET_FILE) override livekit.*, and
// FASTCHAT_LIVEKIT_ENABLED toggles the section. The Docker deployment passes
// the API secret from docker-compose.override.yml, so it never has to be
// written into a mounted config file.
func applyUploadEnvOverrides(cfg *Config) error {
	if raw := strings.TrimSpace(os.Getenv("FASTCHAT_UPLOADS_MAX_FILE_BYTES")); raw != "" {
		parsed, err := strconv.ParseInt(raw, 10, 64)
		if err != nil || parsed <= 0 {
			return fmt.Errorf("%w: FASTCHAT_UPLOADS_MAX_FILE_BYTES=%q", ErrInvalidUploadLimit, raw)
		}
		cfg.Uploads.MaxFileBytes = parsed
	}

	if raw := strings.TrimSpace(os.Getenv("FASTCHAT_UPLOADS_MAX_UNATTACHED_FILE_BYTES")); raw != "" {
		parsed, err := strconv.ParseInt(raw, 10, 64)
		if err != nil || parsed <= 0 {
			return fmt.Errorf("%w: FASTCHAT_UPLOADS_MAX_UNATTACHED_FILE_BYTES=%q", ErrInvalidUploadQuota, raw)
		}
		cfg.Uploads.MaxUnattachedFileBytes = parsed
	}
	return nil
}

func applyEnvOverrides(cfg *Config) error {
	if host := strings.TrimSpace(os.Getenv("FASTCHAT_HOST")); host != "" {
		cfg.Server.Host = host
	}

	if domain := strings.TrimSpace(os.Getenv("FASTCHAT_PUBLIC_DOMAIN")); domain != "" {
		cfg.Server.PublicDomain = domain
	}

	if port := os.Getenv("FASTCHAT_PORT"); port != "" {
		parsed, err := strconv.Atoi(strings.TrimSpace(port))
		if err != nil || parsed < 1 || parsed > 65535 {
			return fmt.Errorf("%w: FASTCHAT_PORT=%q", ErrInvalidPort, port)
		}

		cfg.Server.Port = parsed
	}

	if path := os.Getenv("FASTCHAT_DB_PATH"); path != "" {
		cfg.Database.Path = path
	}

	if dir := os.Getenv("FASTCHAT_UPLOADS_DIR"); dir != "" {
		cfg.Uploads.Dir = dir
	}

	if err := applyUploadEnvOverrides(cfg); err != nil {
		return err
	}

	if path := os.Getenv("FASTCHAT_PUSH_KEY_PATH"); path != "" {
		cfg.Push.KeyPath = path
	}

	if path := os.Getenv("FASTCHAT_FEDERATION_KEY_PATH"); path != "" {
		cfg.Federation.KeyPath = path
	}

	// The end-to-end suite registers many accounts from one address in a
	// minute: the limits are configurable so the suite does not trip them.
	for env, limit := range map[string]*RateLimitConfig{
		"FASTCHAT_SEND_CODE_LIMIT":    &cfg.RateLimits.SendCode,
		"FASTCHAT_VERIFY_CODE_LIMIT":  &cfg.RateLimits.VerifyCode,
		"FASTCHAT_REGISTER_LIMIT":     &cfg.RateLimits.Register,
		"FASTCHAT_GENERAL_RATE_LIMIT": &cfg.RateLimits.General,
	} {
		raw := os.Getenv(env)
		if raw == "" {
			continue
		}
		parsed, err := strconv.Atoi(strings.TrimSpace(raw))
		if err != nil || parsed <= 0 {
			return fmt.Errorf("%w: %s=%q", ErrInvalidRateLimit, env, raw)
		}
		limit.Limit = parsed
	}

	if admins := os.Getenv("FASTCHAT_ADMINS"); admins != "" {
		cfg.Server.Admins = splitList(admins)
	}

	if err := applyTokenExpiryEnv(cfg); err != nil {
		return err
	}

	if origin := os.Getenv("FASTCHAT_CORS_ORIGIN"); origin != "" {
		cfg.CORS.Origin = origin
	}

	if scheme := os.Getenv("FASTCHAT_FEDERATION_SCHEME"); scheme != "" {
		cfg.Federation.Scheme = scheme
	}

	if secret, err := readSecret("FASTCHAT_SMTP_PASSWORD", "FASTCHAT_SMTP_PASSWORD_FILE"); err != nil {
		return err
	} else if secret != "" {
		cfg.Email.SMTP.Password = secret
	}

	if secret, err := readSecret("FASTCHAT_TURN_SECRET", "FASTCHAT_TURN_SECRET_FILE"); err != nil {
		return err
	} else if secret != "" {
		for i := range cfg.ICE.TURN {
			cfg.ICE.TURN[i].Secret = secret
		}
	}

	return applyLiveKitEnvOverrides(cfg)
}

// applyLiveKitEnvOverrides keeps the LiveKit secret out of a mounted config
// file: the Docker deployment passes it from docker-compose.override.yml. The
// *_FILE variant wins over the plain variable, like the SMTP and TURN secrets.
func applyLiveKitEnvOverrides(cfg *Config) error {
	if enabled := os.Getenv("FASTCHAT_LIVEKIT_ENABLED"); enabled != "" {
		parsed, err := strconv.ParseBool(strings.TrimSpace(enabled))
		if err != nil {
			return fmt.Errorf("%w: FASTCHAT_LIVEKIT_ENABLED=%q", ErrInvalidLiveKitEnabled, enabled)
		}
		cfg.LiveKit.Enabled = parsed
	}

	if liveKitURL := strings.TrimSpace(os.Getenv("FASTCHAT_LIVEKIT_URL")); liveKitURL != "" {
		cfg.LiveKit.URL = liveKitURL
	}

	if key := strings.TrimSpace(os.Getenv("FASTCHAT_LIVEKIT_API_KEY")); key != "" {
		cfg.LiveKit.APIKey = key
	}

	if secret, err := readSecret("FASTCHAT_LIVEKIT_API_SECRET", "FASTCHAT_LIVEKIT_API_SECRET_FILE"); err != nil {
		return err
	} else if secret != "" {
		cfg.LiveKit.APISecret = secret
	}

	return nil
}

// readSecret returns a secret from a plain env var or a file holding it.
// The file wins when both are set, and a configured file is authoritative: an
// empty or unreadable file fails startup instead of falling back to the plain
// variable or to YAML. The file must be mode 0600 (no group/other permissions)
// so a secret does not leak through backups or shared dirs.
func readSecret(envName, fileEnvName string) (string, error) {
	if path := strings.TrimSpace(os.Getenv(fileEnvName)); path != "" {
		return readSecretFile(fileEnvName, filepath.Clean(path))
	}

	return strings.TrimSpace(os.Getenv(envName)), nil
}

// readSecretFile opens the file first and checks the descriptor it will read
// from, so a symlink swap between the checks and the read cannot redirect the
// loader to a file with different permissions.
func readSecretFile(fileEnvName, path string) (string, error) {
	file, err := os.Open(path) //nolint:gosec // operator-controlled env path, not request input
	if err != nil {
		return "", fmt.Errorf("read %s: %w", fileEnvName, err)
	}
	defer func() {
		if closeErr := file.Close(); closeErr != nil {
			slog.Warn("failed to close secret file", "env", fileEnvName, "error", closeErr)
		}
	}()

	info, err := file.Stat()
	if err != nil {
		return "", fmt.Errorf("read %s: %w", fileEnvName, err)
	}

	if !info.Mode().IsRegular() {
		return "", fmt.Errorf("%w: %s", ErrSecretNotRegular, fileEnvName)
	}

	if perm := info.Mode().Perm(); perm&0o077 != 0 {
		return "", fmt.Errorf("%w: %s has %04o", ErrSecretFilePermissive, fileEnvName, perm)
	}

	// Read one byte past the cap, so an oversized file is detected instead of
	// silently truncated to a valid-looking secret.
	data, err := io.ReadAll(io.LimitReader(file, maxSecretFileBytes+1))
	if err != nil {
		return "", fmt.Errorf("read %s: %w", fileEnvName, err)
	}

	if len(data) > maxSecretFileBytes {
		return "", fmt.Errorf("%w: %s", ErrSecretFileTooLarge, fileEnvName)
	}

	secret := strings.TrimSpace(string(data))
	if secret == "" {
		return "", fmt.Errorf("%w: %s", ErrSecretFileEmpty, fileEnvName)
	}

	return secret, nil
}

func Load(configPath string) (*Config, error) {
	data, err := os.ReadFile(filepath.Clean(configPath))
	if err != nil {
		return nil, fmt.Errorf("failed to read config file %s: %w", configPath, err)
	}

	var cfg Config
	decoder := yaml.NewDecoder(bytes.NewReader(data))
	// A typo in a security-sensitive key (trusted_proxies, cors.origin,
	// federation.allow_private_addresses) must fail the start, not silently
	// fall back to a default.
	decoder.KnownFields(true)
	if err := decoder.Decode(&cfg); err != nil {
		return nil, fmt.Errorf("failed to parse config: %w", err)
	}

	// YAML cannot distinguish an omitted int from an explicit 0 after
	// decoding into int fields. Inspect the keys separately so omitted TTLs
	// get the built-in default while an explicit 0 keeps its meaning
	// ("no limit").
	var ttlPresence struct {
		MessageEditTTL   *int `yaml:"message_edit_ttl"`
		MessageDeleteTTL *int `yaml:"message_delete_ttl"`
	}
	if err := yaml.Unmarshal(data, &ttlPresence); err != nil {
		return nil, fmt.Errorf("failed to parse config: %w", err)
	}
	if ttlPresence.MessageEditTTL == nil {
		cfg.MessageEditTTL = DefaultMessageEditTTL
	}
	if ttlPresence.MessageDeleteTTL == nil {
		cfg.MessageDeleteTTL = DefaultMessageDeleteTTL
	}

	if cfg.Database.Path == "" {
		return nil, ErrDatabasePathRequired
	}

	if cfg.Server.Host == "" {
		return nil, ErrServerHostRequired
	}

	if cfg.Server.Port == 0 {
		cfg.Server.Port = 8080
	}

	// The environment overrides the file: it is what makes a second local
	// instance possible without a second configuration file.
	if err := applyEnvOverrides(&cfg); err != nil {
		return nil, err
	}

	// Validate after the environment has been applied: FASTCHAT_HOST and
	// FASTCHAT_PUBLIC_DOMAIN write into the same fields, so a typo in a unit
	// file must not reach listen() or the user ids.
	host, err := normalizeServerHost(cfg.Server.Host)
	if err != nil {
		return nil, err
	}
	cfg.Server.Host = host

	if cfg.Server.Port < 1 || cfg.Server.Port > 65535 {
		return nil, fmt.Errorf("%w: got %d", ErrInvalidPort, cfg.Server.Port)
	}

	domain, err := resolveDomain(cfg.Server.Host, cfg.Server.PublicDomain, cfg.Server.Port)
	if err != nil {
		return nil, err
	}
	cfg.Server.Domain = domain

	applyDefaults(&cfg)
	applyICEDefaults(&cfg)
	applyLiveKitDefaults(&cfg)

	// Filesystem paths are resolved against the config file directory so the
	// server does not depend on the working directory it was started from.
	resolveConfigPaths(&cfg, filepath.Dir(configPath))

	if err := validateConfig(&cfg); err != nil {
		return nil, err
	}

	listen := net.JoinHostPort(cfg.Server.Host, strconv.Itoa(cfg.Server.Port))

	slog.Info("config loaded",
		"server_domain", cfg.Server.Domain,
		"listen", listen,
		"database_path", cfg.Database.Path,
		"uploads_dir", cfg.Uploads.Dir,
		"uploads_max_file_bytes", cfg.Uploads.MaxFileBytes,
		"uploads_max_unattached_file_bytes", cfg.Uploads.MaxUnattachedFileBytes,
		"push_key_path", cfg.Push.KeyPath,
		"push_ntfy_url", cfg.Push.NtfyURL,
		"federation_key_path", cfg.Federation.KeyPath,
	)

	return &cfg, nil
}

// applyDefaults fills the zero values documented in prod.yaml.example so the
// rest of the server can rely on them being set.
func applyDefaults(cfg *Config) {
	if cfg.Email.SMTP.From == "" {
		cfg.Email.SMTP.From = "noreply@fastchat.local"
	}

	if cfg.Email.SMTP.Port == 0 {
		cfg.Email.SMTP.Port = 587
	}

	if cfg.Uploads.Dir == "" {
		cfg.Uploads.Dir = "uploads"
	}

	if cfg.Uploads.MaxFileBytes == 0 {
		cfg.Uploads.MaxFileBytes = DefaultMaxFileBytes
	}

	if cfg.Uploads.MaxUnattachedFileBytes == 0 {
		cfg.Uploads.MaxUnattachedFileBytes = max(DefaultMaxUnattachedFileBytes, cfg.Uploads.MaxFileBytes)
	}
	if cfg.Uploads.MaxUserStorageBytes == 0 {
		cfg.Uploads.MaxUserStorageBytes = max(DefaultMaxUserStorageBytes, cfg.Uploads.MaxUnattachedFileBytes)
	}

	if cfg.Auth.TokenExpiry == 0 {
		cfg.Auth.TokenExpiry = 24 * time.Hour
	}

	if cfg.Auth.TokenExpiryWarning == 0 {
		cfg.Auth.TokenExpiryWarning = 5 * time.Minute
	}

	if cfg.Auth.MaxSessionsPerUser == 0 {
		cfg.Auth.MaxSessionsPerUser = 50
	}

	if cfg.Push.KeyPath == "" {
		cfg.Push.KeyPath = "./keys"
	}

	if cfg.Push.NtfyURL == "" {
		cfg.Push.NtfyURL = defaultNtfyPushURL
	}

	if cfg.Federation.Scheme == "" {
		cfg.Federation.Scheme = federationSchemeHTTPS
	}

	// Without a default the empty path reaches LoadOrGenerateKeys and the
	// process dies with "mkdir : no such file or directory".
	if cfg.Federation.KeyPath == "" {
		cfg.Federation.KeyPath = "./keys"
	}

	if cfg.Federation.Timeout == 0 {
		cfg.Federation.Timeout = 10
	}

	setRateLimitDefaults(&cfg.RateLimits.General, 600, time.Minute)
	setRateLimitDefaults(&cfg.RateLimits.SendCode, 5, time.Minute)
	setRateLimitDefaults(&cfg.RateLimits.VerifyCode, 10, time.Minute)
	setRateLimitDefaults(&cfg.RateLimits.Register, 5, 10*time.Minute)
}

// resolveConfigPaths turns relative filesystem paths into absolute ones
// anchored at the config file directory.
func resolveConfigPaths(cfg *Config, baseDir string) {
	absBase, err := filepath.Abs(baseDir)
	if err != nil {
		return
	}

	resolve := func(p string) string {
		if p == "" || filepath.IsAbs(p) {
			return p
		}

		return filepath.Join(absBase, p)
	}

	cfg.Database.Path = resolve(cfg.Database.Path)
	cfg.Uploads.Dir = resolve(cfg.Uploads.Dir)
	cfg.Push.KeyPath = resolve(cfg.Push.KeyPath)
	cfg.Federation.KeyPath = resolve(cfg.Federation.KeyPath)
}

// validateConfig fail-fasts on values that would otherwise start the server
// in a broken or insecure state (negative limits, wrong schemes, bad ports).
func validateConfig(cfg *Config) error {
	if cfg.Server.Port < 1 || cfg.Server.Port > 65535 {
		return fmt.Errorf("%w: got %d", ErrInvalidPort, cfg.Server.Port)
	}

	if !ValidMessageTTL(cfg.MessageEditTTL) || !ValidMessageTTL(cfg.MessageDeleteTTL) {
		return fmt.Errorf("%w: got %d/%d", ErrInvalidTTL, cfg.MessageEditTTL, cfg.MessageDeleteTTL)
	}

	if cfg.Uploads.MaxFileBytes < 1 || cfg.Uploads.MaxFileBytes > MaxUploadLimitBytes {
		return fmt.Errorf("%w: got %d", ErrInvalidUploadLimit, cfg.Uploads.MaxFileBytes)
	}

	outsideQuota := cfg.Uploads.MaxUnattachedFileBytes < cfg.Uploads.MaxFileBytes ||
		cfg.Uploads.MaxUnattachedFileBytes > MaxUploadLimitBytes
	if outsideQuota {
		return fmt.Errorf(
			"%w: got %d (< %d or > %d)",
			ErrInvalidUploadQuota,
			cfg.Uploads.MaxUnattachedFileBytes,
			cfg.Uploads.MaxFileBytes,
			MaxUploadLimitBytes,
		)
	}

	if cfg.Uploads.MaxUserStorageBytes < cfg.Uploads.MaxUnattachedFileBytes ||
		cfg.Uploads.MaxUserStorageBytes > MaxUploadLimitBytes {

		return fmt.Errorf(
			"%w: got %d (< %d or > %d)",
			ErrInvalidUploadQuota,
			cfg.Uploads.MaxUserStorageBytes,
			cfg.Uploads.MaxUnattachedFileBytes,
			MaxUploadLimitBytes,
		)
	}

	if err := validateFederation(&cfg.Federation, cfg.Server.PublicDomain); err != nil {
		return err
	}

	if err := validateAuth(&cfg.Auth); err != nil {
		return err
	}

	if err := validateRateLimits(&cfg.RateLimits); err != nil {
		return err
	}

	if err := validateEmailAndPush(&cfg.Email, &cfg.Push); err != nil {
		return err
	}

	// Debug mode returns verification codes in the HTTP response, so it must
	// never be reachable through a public domain.
	if cfg.Email.DebugMode {
		if cfg.Server.PublicDomain != "" {
			return fmt.Errorf("%w: got %q", ErrUnsafeDebugEmail, cfg.Server.PublicDomain)
		}
		slog.Warn("email.debug_mode is enabled: verification codes are returned in HTTP responses")
	}

	if err := validateTURN(cfg.ICE.TURN, cfg.Server.PublicDomain); err != nil {
		return err
	}

	if err := validateLiveKit(&cfg.LiveKit, cfg.Server.PublicDomain); err != nil {
		return err
	}

	// The env override is stored untrimmed (unlike host/public_domain), so
	// normalize here: a padded wildcard must hit the fail-closed gate below,
	// not slip into IsValidCORSOrigin or the middleware with padding.
	cfg.CORS.Origin = strings.TrimSpace(cfg.CORS.Origin)
	if cfg.CORS.Origin != "" && cfg.CORS.Origin != "*" && !isValidCORSOrigin(cfg.CORS.Origin) {
		return fmt.Errorf("%w: got %q", ErrInvalidCORSOrigin, cfg.CORS.Origin)
	}
	if cfg.CORS.Origin == "*" {
		// A wildcard lets any site read the public endpoints, so it must
		// never be reachable through a public domain — the same fail-closed
		// rule as email.debug_mode. Without a public domain it stays a
		// dev/test convenience.
		if cfg.Server.PublicDomain != "" {
			return fmt.Errorf("%w: got %q", ErrUnsafeCorsWildcard, cfg.Server.PublicDomain)
		}
		slog.Warn("cors.origin is '*': any site can read public endpoints; set the exact frontend origin")
	}

	return nil
}
