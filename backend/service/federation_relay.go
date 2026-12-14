package service

import (
	"fast_chat/model"
)

// RelayDomains lists the servers a change to chat has to reach: the distinct
// remote domains among the members, in member order, without this server and
// without the domains in except. The usual exception is the server the change
// arrived from, so a relay is not echoed back.
func (s *Service) RelayDomains(chat *model.Chat, except ...string) []string {
	if s.cfg == nil || chat == nil {
		return nil
	}

	domains := make([]string, 0, len(chat.Members))
	for _, memberID := range chat.Members {
		domains = append(domains, s.remoteServerFromID(memberID))
	}

	return s.dedupeRelayTargets(domains, except...)
}

// RelayHolders lists the servers that hold another copy of chat: the owner of
// a replica (a private chat with a remote user counts each side as the
// other's holder), or the member servers of a locally owned group. A chat
// whose members are all local has no other holder and yields nothing.
func (s *Service) RelayHolders(chat *model.Chat, except ...string) []string {
	switch {
	case chat.RemoteServer != "":
		return s.dedupeRelayTargets([]string{chat.RemoteServer}, except...)
	case chat.Type == chatTypeGroup || chat.Type == chatTypeChannel:
		return s.RelayDomains(chat, except...)
	default:
		return nil
	}
}

// dedupeRelayTargets drops empty, skipped and repeated domains, keeping the
// order of the candidates. This server is always skipped.
func (s *Service) dedupeRelayTargets(candidates []string, except ...string) []string {
	if s.cfg == nil {
		return nil
	}

	skip := make(map[string]struct{}, len(except)+1)
	skip[s.cfg.Server.Domain] = struct{}{}
	for _, domain := range except {
		skip[domain] = struct{}{}
	}

	out := make([]string, 0, len(candidates))
	seen := make(map[string]struct{}, len(candidates))

	for _, domain := range candidates {
		if domain == "" {
			continue
		}

		if _, skipped := skip[domain]; skipped {
			continue
		}

		if _, duplicate := seen[domain]; duplicate {
			continue
		}

		seen[domain] = struct{}{}
		out = append(out, domain)
	}

	return out
}

// canRelayFrom reports whether this server fans a change to chat out: a
// replica only talks to its owner, and a locally owned chat is the hub. A
// replica carrying LocalChat is the live relay path: the owner forwards a
// message of a third server through it, so it fans out as an owned chat does.
func (s *Service) canRelayFrom(chat *model.Chat) bool {
	return s.fed != nil && s.cfg != nil && (chat.RemoteServer == "" || chat.LocalChat)
}
