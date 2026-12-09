package service

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"regexp"
	"strings"
	"time"
)

const (
	keyFrom             = "from"
	keyText             = "text"
	keyEncrypted        = "encrypted"
	keyEncryptedPayload = "encryptedPayload"
	keyLocation         = "location"
	keyFiles            = "files"
	// EncryptionModeServer is the plaintext bot mode.
	EncryptionModeServer = "server"
	// EncryptionModeE2EE is the end-to-end encrypted bot mode.
	EncryptionModeE2EE = "e2ee"
)

// MaxBotsPerOwner bounds how many bot identities one account can create.
const MaxBotsPerOwner = 20

var (
	ErrBotUsernameInvalid     = errors.New("bot username must match the username rules and end with _bot")
	ErrBotQuotaExceeded       = errors.New("bot limit reached")
	ErrBotUsernameTaken       = errors.New("bot username taken")
	ErrBotUsernameReserved    = errors.New("bot username reserved")
	ErrBotOwnerRequired       = errors.New("bot owner is required")
	ErrBotNotActive           = errors.New("bot is not active")
	ErrBotSelfChat            = errors.New("cannot open a bot chat with a bot")
	ErrBotMarkupInvalid       = errors.New("invalid inline keyboard")
	ErrBotEncryptionRequired  = errors.New("encrypted message required for this bot")
	ErrBotEncryptionForbidden = errors.New("plaintext message required for this bot")
	ErrBotActionInvalid       = errors.New("unsupported bot action")
	ErrBotAttachmentRemote    = errors.New("inline keyboards and locations are not supported for federated bot chats")
	ErrBotGroupMember         = errors.New("bots can only be used in 1-1 chats")
	ErrBotKeysAlreadySet      = errors.New("bot already has E2EE keys")
	// ErrBotDisplayNameInvalid is the same rule as the profile name: one
	// sentence for both endpoints, and errors.Is matches either name.
	ErrBotDisplayNameInvalid = ErrDisplayNameInvalid
	ErrBotIdentityRequired   = errors.New("a bot can only be used through the Bot API")
	ErrBotAnswerTooLong      = errors.New("callback answer is too long")
)

const (
	// maxBotCallbackAnswerRunes mirrors the Telegram limit for the text of a
	// callback answer. The text is pushed to the user over SSE.
	maxBotCallbackAnswerRunes = 200
	// botPollInterval is how often a long poll re-checks the update table.
	botPollInterval = 100 * time.Millisecond
)

var botBaseRE = regexp.MustCompile(`^[a-z0-9](?:[a-z0-9_]{0,26}[a-z0-9])?$`)

// ParseBotUsername validates the bot-specific suffix and the shared username
// body. The total length includes the "_bot" suffix.
func ParseBotUsername(username string) (string, bool) {
	username = strings.ToLower(strings.TrimSpace(username))
	if len(username) < 6 || len(username) > 32 || !strings.HasSuffix(username, "_bot") {
		return "", false
	}
	base := strings.TrimSuffix(username, "_bot")
	// Apply the shared username rules to the base, minus the 3-rune minimum:
	// pay__bot next to pay_bot is confusing and must be rejected.
	if len(base) < 2 || strings.Contains(base, "__") || strings.HasSuffix(base, "_") ||
		!botBaseRE.MatchString(base) {

		return "", false
	}
	return username, true
}

func hashBotToken(token string) string {
	sum := sha256.Sum256([]byte(token))
	return hex.EncodeToString(sum[:])
}

func newBotToken() (string, string, string) {
	raw := make([]byte, 32)
	if _, err := rand.Read(raw); err != nil {
		panic("crypto/rand failed")
	}
	plain := "fcb_" + base64.RawURLEncoding.EncodeToString(raw)
	return plain, hashBotToken(plain), plain[:12]
}
