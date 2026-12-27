package config

import (
	"fmt"
	"log/slog"
	"net"
	"strconv"
	"strings"
)

// maxHostLen is the DNS name limit (RFC 1035). Ids embed the domain, so an
// overlong value would grow every row that stores a user id.
const maxHostLen = 253

type ServerConfig struct {
	// Host is the address the server binds to: "127.0.0.1" for a server
	// behind a local reverse proxy, "0.0.0.0" (or "::") for all interfaces.
	Host string `yaml:"host"`
	Port int    `yaml:"port"`
	// PublicDomain is the address the server is reachable at from other
	// servers: it becomes the domain part of every user id (nick:domain) and
	// the target of federation requests. It may include a port.
	//
	// When empty it is derived from Host and Port. That fits development,
	// where the bind address is reachable too, but a production server behind
	// a TLS proxy on :443 must set it explicitly — otherwise every id carries
	// the internal port and peers would try to reach that port.
	PublicDomain string `yaml:"public_domain"`
	Domain       string `yaml:"-"` // computed from PublicDomain or Host + Port
	StaticDir    string `yaml:"static_dir"`
	// DocsEnabled serves /docs and /openapi.json. Off by default: the spec
	// fingerprints the deployed API version to unauthenticated clients.
	DocsEnabled bool `yaml:"docs_enabled"`
	// TrustedProxies lists the IPs/CIDRs of reverse proxies in front of this
	// server, so the client address can be recovered from X-Forwarded-For.
	//
	// List proxy hops only, never the address space of real clients. The
	// resolver walks the forwarding chain from the right and skips every entry
	// that falls inside a trusted range, so a client connecting from a trusted
	// range is indistinguishable from a proxy: it gets skipped and the address
	// it forged to its left becomes the rate limit key.
	//
	// Narrowing this list is the operator's job: only the deployment knows
	// which hops are its own proxies. The same list gates the HSTS signal —
	// Strict-Transport-Security is sent only when the request is known to be
	// HTTPS (direct TLS or X-Forwarded-Proto from a trusted proxy). The HSTS
	// value carries no preload directive deliberately: preloading is a
	// one-way, domain-wide commitment the server must not opt into on the
	// operator's behalf.
	TrustedProxies []string `yaml:"trusted_proxies"`
	// Admins lists the e-mail addresses that get the administrator role.
	// E-mail is verified before an account exists, so a configured entry
	// cannot be claimed by registering a username first.
	Admins []string `yaml:"admins"`
}

// resolveDomain derives the identity domain — the ":domain" part of every
// user id and the target of federation requests. An explicit public_domain
// wins; otherwise host:port is used, which is what a dev instance bound to
// localhost wants. A wildcard bind address has no usable identity of its own,
// so it demands an explicit public_domain instead of advertising "0.0.0.0".
func resolveDomain(host, publicDomain string, port int) (string, error) {
	if publicDomain != "" {
		return normalizePublicDomain(publicDomain)
	}

	if isWildcardHost(host) {
		return "", fmt.Errorf("%w: host=%q", ErrPublicDomainRequired, host)
	}

	if ip := net.ParseIP(host); ip != nil && (ip.IsLoopback() || ip.IsPrivate()) {
		slog.Warn("server.public_domain is empty while the bind address is not public;"+
			" user ids will carry this address", "host", host)
	}

	return net.JoinHostPort(host, strconv.Itoa(port)), nil
}

// isWildcardHost reports whether the bind address covers every interface.
// Hosts are stored without brackets: normalizeServerHost strips them.
func isWildcardHost(host string) bool {
	if ip := net.ParseIP(host); ip != nil {
		return ip.IsUnspecified()
	}

	return false
}

// normalizeServerHost validates the bind address and returns it in the form
// net.JoinHostPort expects: brackets around IPv6 are removed, so "[::1]"
// becomes "::1" instead of turning into "[[::1]]:8080" later. A URL, a path or
// an address that already carries a port is rejected here, otherwise it would
// fail at listen time with an obscure error.
func normalizeServerHost(raw string) (string, error) {
	host := strings.TrimSpace(raw)

	invalidHost := host == "" || host != raw ||
		strings.ContainsAny(host, " \t\r\n/") ||
		strings.Contains(host, "://")
	if invalidHost {
		return "", fmt.Errorf("%w: got %q", ErrInvalidServerHost, raw)
	}

	if strings.HasPrefix(host, "[") && strings.HasSuffix(host, "]") {
		host = host[1 : len(host)-1]
	}

	// A colon is allowed only inside an IPv6 literal: "127.0.0.1:8080" is a
	// common mistake and net.JoinHostPort would yield "[127.0.0.1:8080]:8080".
	if strings.Contains(host, ":") && net.ParseIP(host) == nil {
		return "", fmt.Errorf("%w: got %q (the port has its own option)", ErrInvalidServerHost, raw)
	}

	if len(host) > maxHostLen {
		return "", fmt.Errorf("%w: got %d characters", ErrInvalidServerHost, len(host))
	}

	return host, nil
}

// normalizePublicDomain accepts "host", "host:port" and "[v6-addr]:port" and
// returns the canonical form stored in user ids: lower case, no trailing dot,
// IPv6 in brackets. A bare IPv6 literal is rejected because it is
// indistinguishable from "host:port" here. Characters the federation layer
// refuses later (see RemoteServerFromID) are rejected too, so a config that
// parses cannot produce ids that break federation.
func normalizePublicDomain(raw string) (string, error) {
	invalidDomain := raw != strings.TrimSpace(raw) ||
		strings.ContainsAny(raw, " \t\r\n/") ||
		strings.ContainsAny(raw, "@?#")
	if invalidDomain {
		return "", fmt.Errorf("%w: got %q", ErrInvalidPublicDomain, raw)
	}

	host, port := raw, ""

	switch {
	case strings.HasPrefix(raw, "["):
		h, p, err := net.SplitHostPort(raw)
		if err != nil {
			return "", fmt.Errorf("%w: got %q", ErrInvalidPublicDomain, raw)
		}

		host, port = h, p

	case strings.Count(raw, ":") == 1:
		h, p, err := net.SplitHostPort(raw)
		if err != nil || p == "" {
			return "", fmt.Errorf("%w: got %q", ErrInvalidPublicDomain, raw)
		}

		host, port = h, p

	case strings.Count(raw, ":") > 1:
		return "", fmt.Errorf("%w: got %q (bracket an IPv6 address as [addr]:port)",
			ErrInvalidPublicDomain, raw)
	}

	if host == "" {
		return "", fmt.Errorf("%w: got %q", ErrInvalidPublicDomain, raw)
	}

	if ip := net.ParseIP(host); ip != nil && ip.IsUnspecified() {
		return "", fmt.Errorf("%w: got %q (an unspecified address is not a public identity)",
			ErrInvalidPublicDomain, raw)
	}

	if port != "" {
		parsed, err := strconv.Atoi(port)
		if err != nil || parsed < 1 || parsed > 65535 {
			return "", fmt.Errorf("%w: got %q", ErrInvalidPublicDomain, raw)
		}

		port = strconv.Itoa(parsed)
	}

	host = strings.ToLower(strings.TrimSuffix(host, "."))

	if host == "" || len(host) > maxHostLen {
		return "", fmt.Errorf("%w: got %q", ErrInvalidPublicDomain, raw)
	}

	if port != "" {
		return net.JoinHostPort(host, port), nil
	}

	return host, nil
}
