package repository

import (
	"time"

	"fast_chat/model"
)

// DeltaPage is one bounded page of a sync delta list with its keyset
// continuation cursor. Empty NextSince (via HasMore=false) ends paging.
type DeltaPage[T any] struct {
	Rows      []T
	NextSince time.Time
	NextID    string
	HasMore   bool
}

// ReactionAggregateChange is one message whose reaction aggregate changed:
// an add or a removal touched it at UpdatedAt (the max of the two).
type ReactionAggregateChange struct {
	MessageID string
	ChatID    string
	UpdatedAt time.Time
}

// ReadStatusChange is one read/delivery receipt changed since the cursor,
// with the chat it belongs to so the delta stays scoped to the requesting
// user's chats.
type ReadStatusChange struct {
	MessageID string
	ChatID    string
	UserID    string
	Status    string
	ReadAt    time.Time
}

// ChannelSearchHit is a public channel matched by the discovery search. The
// viewer-specific fields are computed in the same pass.
type ChannelSearchHit struct {
	Chat        *model.Chat
	MemberCount int
	Subscribed  bool
}

// MessageEditExtras carries the optional side updates of a message edit so
// text, location, markup, mentions and attachments commit in one transaction.
type MessageEditExtras struct {
	SetReplyMarkup bool
	ReplyMarkup    *model.InlineKeyboardMarkup
	SetMentions    bool
	Mentions       []string
	SetFiles       bool
	FileIDs        []string
}
