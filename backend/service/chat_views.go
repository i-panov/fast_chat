package service

import (
	"context"
	"time"

	"fast_chat/model"
)

// MemberView is the transport-neutral member descriptor used by chat views
// and SSE events.
type MemberView struct {
	ID          string `json:"id"`
	Username    string `json:"username"`
	Nick        string `json:"nick"`
	DisplayName string `json:"displayName,omitempty"`
	IsBot       bool   `json:"isBot,omitempty"`
	Online      bool   `json:"online,omitempty"`
	AvatarURL   string `json:"avatarUrl,omitempty"`
	// Role is the member's standing in the chat (owner/admin/member/
	// subscriber). A channel needs it on the client to label admins and to
	// seal the post author to them.
	Role string `json:"role,omitempty"`
	// LastSeenAt is filled for the members of a private chat only. A group
	// view is shared with everyone in it, and a coarse "last seen" there
	// would leak activity that the row has no use for.
	LastSeenAt *time.Time `json:"lastSeenAt,omitempty"`
}

// ChatView is the transport-neutral enriched chat descriptor. Its JSON shape
// matches the pre-migration handler DTO so SSE events and HTTP payloads stay
// byte-identical during the migration.
type ChatView struct {
	ID                string       `json:"id"`
	Type              string       `json:"type"`
	Name              string       `json:"name"`
	OwnerID           string       `json:"ownerId"`
	AvatarURL         string       `json:"avatarUrl,omitempty"`
	PinnedMessageIDs  []string     `json:"pinnedMessageIds,omitempty"` //nolint:tagliatelle // the API uses lower-case Id
	Members           []MemberView `json:"members"`
	BotID             string       `json:"botId,omitempty"`
	IsBotChat         bool         `json:"isBotChat,omitempty"`
	BotEncryptionMode string       `json:"botEncryptionMode,omitempty"`
	Description       string       `json:"description,omitempty"`
	// EncryptionMode is the channel's mode ("server" for a public channel,
	// "e2ee" for a private one). Empty for every other chat type.
	EncryptionMode string `json:"encryptionMode,omitempty"`
	// MyRole is the viewer's role in this chat: owner/admin may post in a
	// channel, subscriber may only read. The client hides the composer from
	// the last group; the server enforces the same rule.
	MyRole       string             `json:"myRole,omitempty"`
	CreatedAt    time.Time          `json:"createdAt"`
	LastMessage  *model.LastMessage `json:"lastMessage,omitempty"`
	UnreadCount  int                `json:"unreadCount"`
	MentionCount int                `json:"mentionCount,omitempty"`
	PinnedAt     *time.Time         `json:"pinnedAt,omitempty"`
	// ActiveGroupCall renders the "call in progress" badge and lets a page
	// load resume the call screen without waiting for an SSE event.
	ActiveGroupCall *GroupCallView `json:"activeGroupCall,omitempty"`
	// HostedRemotely marks a replica chat. The client uses it instead of
	// guessing from member domains.
	HostedRemotely bool `json:"hostedRemotely,omitempty"`
	// Username is the channel handle (local handle or name@owner on a
	// replica).
	Username string `json:"username,omitempty"`
}

// EnrichChatFromNicks builds a ChatView, resolving avatar URL, member nicks
// and online status from the store. When nicks is non-nil it is used as a
// ready-made nick lookup; the member profiles themselves are loaded in one
// batched query, not per member. Empty viewerID skips the per-user fields.
func (s *Service) EnrichChatFromNicks(ctx context.Context, chat *model.Chat, nicks map[string]string, viewerID string) ChatView {
	state, err := s.loadChatListState(ctx, viewerID, []string{chat.ID})
	if err != nil {
		log().Warn("failed to load the chat list state", "chatID", chat.ID, "err", err)
	}

	return s.enrichChatFromNicks(ctx, chat, nicks, state, nil, viewerID)
}

// enrichChatFromNicks builds the view from an already loaded list state. A
// nil lastSeen map asks for the trail of a direct chat; a list path passes
// one batch for all chats.
func (s *Service) enrichChatFromNicks(
	ctx context.Context,
	chat *model.Chat,
	nicks map[string]string,
	state chatListState,
	lastSeen map[string]time.Time,
	viewerID string,
) ChatView {

	view := ChatView{
		ID:                chat.ID,
		Type:              chat.Type,
		Name:              chat.Name,
		OwnerID:           chat.OwnerID,
		BotID:             chat.BotID,
		IsBotChat:         chat.BotID != "",
		BotEncryptionMode: chat.BotEncryptionMode,
		CreatedAt:         chat.CreatedAt,
		HostedRemotely:    chat.RemoteServer != "",
		Username:          chat.Username,
	}

	if chat.AvatarFileID != "" {
		if f, err := s.repos.Files.GetFile(ctx, chat.AvatarFileID); err == nil {
			view.AvatarURL = f.ToFileInfo().URL
		}
	}

	if chat.BotID != "" {
		bot, err := s.repos.Bots.GetBotE(ctx, chat.BotID)
		if err != nil {
			log().Warn("failed to load bot for chat view", "chatID", chat.ID, "botID", chat.BotID, "err", err)
		} else if bot != nil {
			view.BotEncryptionMode = bot.EncryptionMode
		}
	}

	if ids, err := s.repos.Pins.GetPinnedMessageIDs(ctx, chat.ID); err == nil {
		view.PinnedMessageIDs = ids
	}

	users := s.repos.Users.GetUsersFullByIDs(ctx, chat.Members)

	// The last-seen trail explains an absent peer in a direct chat. Groups
	// keep the member count instead, and bots are always "bot" no matter
	// when their API last answered.
	if chat.Type == callChatTypePrivate && lastSeen == nil {
		lastSeen = s.repos.Presence.LastSeenByUserIDs(ctx, chat.Members)
	}

	for _, member := range chat.Members {
		nick, ok := nicks[member]
		profile := users[member]
		avatarURL := ""
		if profile != nil {
			if !ok {
				nick = profile.Username
			}
			if profile.AvatarFileID != "" {
				avatarURL = "/api/files/" + profile.AvatarFileID
			}
		} else if !ok {
			nick = member
		}

		memberView := MemberView{
			ID: member, Nick: nick, Online: s.repos.Presence.IsOnline(member), AvatarURL: avatarURL,
			Role: chat.Roles[member],
		}
		if profile != nil {
			memberView.Username = profile.Username
			memberView.DisplayName = profile.DisplayName
			memberView.IsBot = profile.IsBot
		}
		if chat.Type == callChatTypePrivate && !memberView.IsBot {
			if seen, ok := lastSeen[member]; ok && !seen.IsZero() {
				seen := seen
				memberView.LastSeenAt = &seen
			}
		}
		view.Members = append(view.Members, memberView)
	}

	applyChatListState(&view, chat.ID, state)
	view.LastMessage = maskChannelLastMessageForViewer(chat, viewerID, view.LastMessage)
	if call, ok := state.activeCalls[chat.ID]; ok {
		live := s.groupCallViewWithLive(ctx, call)
		view.ActiveGroupCall = &live
	}

	return view
}

// EnrichChat builds the chat-wide view used by broadcasts. It never carries
// the per-user fields (unread counter, pin instant): one broadcast view goes
// to every member, so those fields would leak or reset their state.
func (s *Service) EnrichChat(ctx context.Context, chat *model.Chat) ChatView {
	return s.EnrichChatFromNicks(ctx, chat, nil, "")
}

// ChatViewFor builds the view a specific user may see: the enriched chat with
// the per-user fields and the presence of a blocked private peer masked. The
// profile itself stays — the chat row still has to render — but online state is
// a live channel a block must close, or the blocker keeps leaking activity to
// the blocked user.
func (s *Service) ChatViewFor(ctx context.Context, c *model.Chat, viewerID string) ChatView {
	view := s.EnrichChatFromNicks(ctx, c, nil, viewerID)
	view.Description = c.Description
	view.EncryptionMode = c.EncryptionMode
	view.MyRole = RoleOf(c, viewerID)
	view.LastMessage = maskChannelLastMessageForViewer(c, viewerID, view.LastMessage)
	s.maskBlockedPeerPresence(ctx, &view, viewerID)

	return view
}

func (s *Service) maskBlockedPeerPresence(ctx context.Context, view *ChatView, viewerID string) {
	if viewerID == "" || view.Type != callChatTypePrivate {
		return
	}

	for idx := range view.Members {
		if view.Members[idx].ID == viewerID {
			continue
		}

		if s.IsBlockedBetween(ctx, viewerID, view.Members[idx].ID) {
			view.Members[idx].Online = false
			// The block closes the activity channel as well: a precise
			// "last seen" would keep reporting the peer the blocker asked
			// to hear nothing from.
			view.Members[idx].LastSeenAt = nil
		}
	}
}

// maskBlockedSyncPresence applies a preloaded block set to the chat list of
// one sync response. The online map is masked separately; this pass clears
// the last-seen instant, which is present only on direct chats.
func maskBlockedSyncPresence(views []SyncChatDTO, blocked map[string]struct{}) {
	if len(blocked) == 0 {
		return
	}

	for idx := range views {
		if views[idx].Type != callChatTypePrivate {
			continue
		}
		for memberIdx := range views[idx].Members {
			member := &views[idx].Members[memberIdx]
			if _, ok := blocked[member.ID]; ok {
				member.Online = false
				member.LastSeenAt = nil
			}
		}
	}
}
