package store

import (
	"fast_chat/store/repository"
)

// sqliteRepositories adapts Store's existing methods to the domain contracts
// in package repository. The embedded pointer keeps the SQLite implementation
// thin while callers depend only on the interfaces.
type sqliteRepositories struct {
	*Store
}

func (s *Store) Repositories() repository.Repositories {
	adapter := sqliteRepositories{Store: s}
	return repository.Repositories{
		Users:       adapter,
		Auth:        adapter,
		Presence:    adapter,
		Admin:       adapter,
		Chats:       adapter,
		Invites:     adapter,
		ChannelKeys: adapter,
		Messages:    adapter,
		Threads:     adapter,
		Reads:       adapter,
		Reactions:   adapter,
		Pins:        adapter,
		Files:       adapter,
		Bots:        adapter,
		Push:        adapter,
		Blocks:      adapter,
		GroupCalls:  adapter,
		Federation:  adapter,
		Aliases:     adapter,
	}
}

var (
	_ repository.UserRepository       = sqliteRepositories{}
	_ repository.AuthRepository       = sqliteRepositories{}
	_ repository.PresenceRepository   = sqliteRepositories{}
	_ repository.AdminRepository      = sqliteRepositories{}
	_ repository.ChatRepository       = sqliteRepositories{}
	_ repository.InviteRepository     = sqliteRepositories{}
	_ repository.ChannelKeyRepository = sqliteRepositories{}
	_ repository.MessageRepository    = sqliteRepositories{}
	_ repository.ThreadRepository     = sqliteRepositories{}
	_ repository.ReadRepository       = sqliteRepositories{}
	_ repository.ReactionRepository   = sqliteRepositories{}
	_ repository.PinRepository        = sqliteRepositories{}
	_ repository.FileRepository       = sqliteRepositories{}
	_ repository.BotRepository        = sqliteRepositories{}
	_ repository.PushRepository       = sqliteRepositories{}
	_ repository.BlockRepository      = sqliteRepositories{}
	_ repository.GroupCallRepository  = sqliteRepositories{}
	_ repository.FederationRepository = sqliteRepositories{}
	_ repository.AliasRepository      = sqliteRepositories{}
)
