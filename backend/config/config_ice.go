package config

import (
	"fmt"
	"strings"
)

// ICEConfig lists the ICE servers a browser may use to reach its peer.
type ICEConfig struct {
	STUN []string     `json:"stun" yaml:"stun"`
	TURN []TURNServer `json:"turn" yaml:"turn"`
}

// TURNServer is one relay for the media stream. The credentials are handed
// to every authorized client, so a static password makes the relay usable by
// anyone who can open the site — the TURN REST API is the safer setup.
//
// Operators must also bound relay usage in coturn itself (total-quota,
// user-quota, max-bw-*): the server mints credentials per user/call but does
// not meter relayed media bytes.
type TURNServer struct {
	URLs []string `json:"urls" yaml:"urls"` //nolint:tagliatelle // the field name is fixed by the WebRTC API
	// Secret is the shared key of the TURN REST API: coturn is started with
	// use-auth-secret and the same static-auth-secret, and every client gets
	// its own short-lived password instead of a shared one. The key never
	// leaves the server, so it has no JSON name at all.
	Secret     string `json:"-"          yaml:"secret"`
	Username   string `json:"username"   yaml:"username"`
	Credential string `json:"credential" yaml:"credential"`
}

// applyICEDefaults fills the ICE lists, so the client never receives null:
// a configuration without the section would break it.
func applyICEDefaults(cfg *Config) {
	if cfg.ICE.STUN == nil {
		cfg.ICE.STUN = []string{}
	}

	if cfg.ICE.TURN == nil {
		cfg.ICE.TURN = []TURNServer{}
	}
}

// validateTURN checks that every relay entry lists a usable URL. A public
// domain marks a production deployment, so static credentials (a password
// that never expires and reaches every authorized client) are refused
// unless the TURN REST API secret is configured — the same fail-closed rule
// as email.debug_mode. Static credentials stay valid for the local setup
// without a public domain.
func validateTURN(servers []TURNServer, publicDomain string) error {
	for idx, server := range servers {
		if len(server.URLs) == 0 {
			return fmt.Errorf("%w: ice.turn[%d]", ErrInvalidTURNConfig, idx)
		}

		for _, rawURL := range server.URLs {
			if strings.TrimSpace(rawURL) == "" {
				return fmt.Errorf("%w: ice.turn[%d] has an empty url", ErrInvalidTURNConfig, idx)
			}
		}

		if publicDomain != "" && strings.TrimSpace(server.Secret) == "" &&
			(strings.TrimSpace(server.Username) != "" || strings.TrimSpace(server.Credential) != "") {

			return fmt.Errorf("%w: ice.turn[%d]", ErrStaticTurnWithPublicDomain, idx)
		}
	}

	return nil
}
