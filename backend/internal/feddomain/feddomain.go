// Package feddomain canonicalizes federation peer domains before they are
// compared, stored or relayed. Without one canonical form, case, a trailing
// dot or an explicit default port lets the same peer bypass blocklists and
// split its identities into several unrelated domains.
package feddomain

import (
	"net"
	"strings"
)

// Normalize returns the canonical form of a federation domain: lower case,
// no trailing dot on the host and no explicit :443 default port. IPv6 hosts
// keep brackets in host:port form and are canonicalized through net.ParseIP.
func Normalize(raw string) string {
	domain := strings.TrimSpace(raw)
	if domain == "" {
		return ""
	}

	if host, port, err := net.SplitHostPort(domain); err == nil {
		host = canonicalHost(host)
		if host == "" {
			return ""
		}
		if port == "443" {
			return host
		}
		return net.JoinHostPort(host, port)
	}

	if strings.HasPrefix(domain, "[") && strings.HasSuffix(domain, "]") {
		host := canonicalHost(domain[1 : len(domain)-1])
		if host == "" {
			return ""
		}
		return "[" + host + "]"
	}

	if strings.Count(domain, ":") > 1 {
		if ip := net.ParseIP(domain); ip != nil {
			return strings.ToLower(ip.String())
		}
		return strings.ToLower(domain)
	}

	return canonicalHost(domain)
}

func canonicalHost(host string) string {
	host = strings.TrimSpace(host)
	if host == "" {
		return ""
	}
	host = strings.TrimSuffix(strings.ToLower(host), ".")
	if ip := net.ParseIP(host); ip != nil {
		return strings.ToLower(ip.String())
	}
	return host
}

// NormalizeList parses a comma-separated peer list, canonicalizes every entry
// and drops empties and duplicates while preserving a deterministic order.
func NormalizeList(list string) string {
	seen := make(map[string]struct{})
	out := make([]string, 0)
	for entry := range strings.SplitSeq(list, ",") {
		normalized := Normalize(entry)
		if normalized == "" {
			continue
		}
		if _, dup := seen[normalized]; dup {
			continue
		}
		seen[normalized] = struct{}{}
		out = append(out, normalized)
	}
	return strings.Join(out, ",")
}
