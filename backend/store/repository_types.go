package store

import "fast_chat/store/repository"

// Aliases keep the store package's historical API while the domain contracts
// in repository own the canonical value types.
type (
	DeltaPage[T any]        = repository.DeltaPage[T]
	ReactionAggregateChange = repository.ReactionAggregateChange
	ReadStatusChange        = repository.ReadStatusChange
	ChannelSearchHit        = repository.ChannelSearchHit
	MessageEditExtras       = repository.MessageEditExtras
)
