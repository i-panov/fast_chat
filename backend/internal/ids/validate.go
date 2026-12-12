package ids

import "strings"

// MaxIDLen bounds a client-chosen identifier: a message id, a thread id or a
// chat id assigned by a peer. The service enforces the same limit on message
// ids; it lives here so every layer agrees without importing service.
const MaxIDLen = 128

// ValidOpaqueID reports whether id is safe to use as a client-chosen
// identifier. Only letters, digits, '.', '_' and '-' are accepted, so the id
// can travel as one URL path segment between servers: an unescaped '?', '/'
// or '#' in a message id would retarget the federated request on the peer.
// The two relative segments are refused as well, because a proxy in front of
// the peer may resolve them before the request arrives.
func ValidOpaqueID(id string) bool {
	if id == "" || len(id) > MaxIDLen || id == "." || id == ".." {
		return false
	}

	for i := range len(id) {
		if !isIDChar(id[i]) {
			return false
		}
	}

	return true
}

func isIDChar(c byte) bool {
	switch {
	case c >= 'a' && c <= 'z', c >= 'A' && c <= 'Z', c >= '0' && c <= '9', c == '.', c == '_', c == '-':
		return true
	default:
		return false
	}
}

// ValidUserID reports whether id is a well-formed federated user id
// ("nick:domain"): a valid identifier body and a non-empty domain. The domain
// is validated where the id is resolved (service.RemoteServerFromIDFor); this
// only rejects the bodies that could never name an account.
func ValidUserID(id string) bool {
	nick, domain, ok := strings.Cut(id, ":")

	return ok && ValidOpaqueID(nick) && domain != ""
}
