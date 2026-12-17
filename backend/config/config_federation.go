package config

import (
	"fmt"
	"log/slog"
)

type FederationConfig struct {
	Scheme  string `yaml:"scheme"`
	Timeout int    `yaml:"timeout"`
	KeyPath string `yaml:"key_path"`
	// AllowPrivateAddresses lifts the SSRF protection of the federation
	// client, so peers on the loopback or a private network can be reached.
	// It exists for the local setup with several instances and must stay off
	// in production.
	AllowPrivateAddresses bool `yaml:"allow_private_addresses"`
}

// validateFederation checks the outbound federation scheme and timeout.
//
// A public domain marks a production deployment. Plain http (a peer key and
// every signature travel in clear text, so an active MITM can impersonate any
// peer) and allow_private_addresses (lifts the SSRF guard) are refused there,
// the same way email.debug_mode is refused: both are loopback-only tools.
func validateFederation(fed *FederationConfig, publicDomain string) error {
	switch fed.Scheme {
	case federationSchemeHTTP, federationSchemeHTTPS:
	default:
		return fmt.Errorf("%w: got %q", ErrInvalidFedScheme, fed.Scheme)
	}

	if fed.Timeout < 1 || fed.Timeout > 300 {
		return fmt.Errorf("%w: got %d", ErrInvalidFedTimeout, fed.Timeout)
	}

	if publicDomain != "" && (fed.Scheme != federationSchemeHTTPS || fed.AllowPrivateAddresses) {
		return fmt.Errorf("%w: scheme=%q allow_private_addresses=%t",
			ErrUnsafeFederation, fed.Scheme, fed.AllowPrivateAddresses)
	}

	if fed.AllowPrivateAddresses {
		slog.Warn("federation.allow_private_addresses is enabled: the SSRF guard is off")
	}

	return nil
}
