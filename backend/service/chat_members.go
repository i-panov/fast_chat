package service

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"slices"
	"strings"
	"unicode/utf8"

	"fast_chat/federation"
	"fast_chat/model"
	"fast_chat/sse"
	"fast_chat/store"
)

// GroupMemberNotFoundError carries the offending member ID so the transport
// can echo it back verbatim ("user not found: <id>").
type GroupMemberNotFoundError struct{ ID string }

func (e *GroupMemberNotFoundError) Error() string { return "user not found: " + e.ID }

// CreatePrivateChat builds a direct chat between two users. Federated peers
// are resolved by their ID; local peers are validated to exist. The returned
// view is the enriched chat ready for the transport response.
func (s *Service) CreatePrivateChat(ctx context.Context, userID, withUserID string, isBot bool) (ChatView, error) {
	if withUserID == "" {
		return ChatView{}, ErrWithUserRequired
	}

	if withUserID == userID {
		return ChatView{}, ErrChatWithSelf
	}
	if s.IsBlockedBetween(ctx, userID, withUserID) {
		return ChatView{}, ErrUserBlocked
	}

	remoteServer := s.remoteServerFromID(withUserID)
	if remoteServer == s.cfg.Server.Domain {
		remoteServer = ""
	}

	if remoteServer == "" {
		target, err := s.repos.Users.GetUserByIDE(ctx, withUserID)
		if err != nil {
			return ChatView{}, err
		}
		if target == nil {
			return ChatView{}, ErrUserNotFound
		}
		if target.IsBot {
			return s.OpenBotChat(ctx, userID, target.Username)
		}
	}

	chat, err := s.repos.Chats.CreateChat(ctx, userID, withUserID, remoteServer)
	if err != nil {
		return ChatView{}, err
	}

	// Only the opener's own tombstone is cleared. The other side keeps the
	// chat hidden until a real message arrives: merely opening a dialog must
	// not resurrect it in their list.
	if err := s.repos.Chats.ClearChatDeletes(ctx, chat.ID, userID); err != nil {
		return ChatView{}, err
	}

	// isBot is a client hint, not proof: only an authoritative lookup (a local
	// bot account or the peer's bot metadata) may mark a chat as a bot chat.
	// Trusting the flag would let a caller downgrade a normal E2EE dialog to
	// plaintext by claiming the peer is a server-mode bot.
	if isBot && remoteServer != "" {
		if mode, ok := s.remoteBotEncryptionMode(ctx, withUserID, remoteServer); ok {
			if err := s.repos.Chats.SetChatBot(ctx, chat.ID, withUserID, mode); err != nil {
				return ChatView{}, err
			}
			chat.BotID = withUserID
			chat.BotEncryptionMode = mode
		}
	}

	view := s.ChatViewFor(ctx, chat, userID)
	s.sendEvent(userID, sse.Event{Event: eventChatCreated, Data: view})

	if remoteServer == "" {
		s.sendEvent(withUserID, sse.Event{Event: eventChatCreated, Data: s.EnrichChat(ctx, chat)})
	}

	return view, nil
}

// CreateGroupChat validates and creates a group chat, then notifies all
// members over the realtime hub. Group members must be local to this server.
func (s *Service) CreateGroupChat(ctx context.Context, ownerID, name string, memberIDs []string) (ChatView, error) {
	return s.createGroupChat(ctx, ownerID, name, memberIDs, "")
}

// CreateGroupChatWithIntent is the retry-idempotent form used by the queued
// create-group outbox intent: the server deduplicates by (owner, intentID).
func (s *Service) CreateGroupChatWithIntent(ctx context.Context, ownerID, name string, memberIDs []string, intentID string) (ChatView, error) {
	if intentID != "" && !validChatIntentID(intentID) {
		return ChatView{}, ErrIntentIDInvalid
	}
	return s.createGroupChat(ctx, ownerID, name, memberIDs, intentID)
}

func validChatIntentID(value string) bool {
	if value == "" || len(value) > 128 {
		return false
	}
	for i := range len(value) {
		c := value[i]
		if (c < 'a' || c > 'z') && (c < 'A' || c > 'Z') && (c < '0' || c > '9') && c != '-' && c != '_' {
			return false
		}
	}
	return true
}

func (s *Service) createGroupChat(ctx context.Context, ownerID, name string, memberIDs []string, intentID string) (ChatView, error) {
	name = strings.TrimSpace(name)
	if name == "" || utf8.RuneCountInString(name) > groupNameMaxLen {
		return ChatView{}, ErrGroupNameInvalid
	}

	// Reject before the per-member block checks and lookups below.
	if len(memberIDs) > MaxGroupMembers {
		return ChatView{}, ErrTooManyMembers
	}

	seen := make(map[string]struct{}, len(memberIDs)+1)
	cleaned := make([]string, 0, len(memberIDs)+1)

	for _, memberID := range memberIDs {
		if memberID == "" {
			continue
		}

		if _, ok := seen[memberID]; ok {
			continue
		}

		if s.IsBlockedBetween(ctx, ownerID, memberID) {
			return ChatView{}, ErrUserBlocked
		}

		seen[memberID] = struct{}{}
		cleaned = append(cleaned, memberID)
	}

	remoteDomains := make(map[string]struct{})
	for _, memberID := range cleaned {
		remoteServer := s.remoteServerFromID(memberID)
		if remoteServer != "" && remoteServer != s.cfg.Server.Domain {
			if s.fed == nil {
				return ChatView{}, ErrGroupRemoteMemb
			}
			remoteDomains[remoteServer] = struct{}{}
			continue
		}

		target, err := s.repos.Users.GetUserByIDE(ctx, memberID)
		if err != nil {
			return ChatView{}, err
		}
		if target == nil {
			return ChatView{}, &GroupMemberNotFoundError{ID: memberID}
		}
		if target.IsBot {
			return ChatView{}, ErrBotGroupMember
		}
	}

	chat, created, err := s.repos.Chats.CreateGroupChatWithIntent(ctx, intentID, name, ownerID, cleaned, "")
	if err != nil {
		return ChatView{}, err
	}
	if !created {
		// A retried intent after a lost response: return the already created
		// chat without re-broadcasting or re-replicating it.
		return s.ChatViewFor(ctx, chat, ownerID), nil
	}

	view := s.ChatViewFor(ctx, chat, ownerID)
	eventView := s.EnrichChat(ctx, chat)
	for _, memberID := range chat.Members {
		s.sendEvent(memberID, sse.Event{Event: eventChatCreated, Data: eventView})
	}
	for domain := range remoteDomains {
		s.replicateGroupMembership(ctx, chat, domain)
	}

	return view, nil
}

// AddChatMemberBy is the actor-aware member add used by the HTTP transport:
// adding a bot admin to a channel is a channel-owner-only operation, so an
// admin cannot grant their own bot the channel keys and posting rights.
func (s *Service) AddChatMemberBy(ctx context.Context, chatID, userID, actorID string) (ChatView, error) {
	if actorID != "" {
		chat, err := s.repos.Chats.GetChatE(ctx, chatID)
		if err != nil {
			return ChatView{}, err
		}
		if chat == nil {
			return ChatView{}, ErrChatNotFound
		}
		target, err := s.repos.Users.GetUserByIDE(ctx, userID)
		if err != nil {
			return ChatView{}, err
		}
		if target != nil && target.IsBot &&
			chat.Type == chatTypeChannel && !CanManageAdmins(chat, actorID) {

			return ChatView{}, ErrChannelRoleForbidden
		}
	}
	return s.AddChatMember(ctx, chatID, userID)
}

// AddChatMember validates the invitee, adds them to the group and notifies
// all members.
//
//nolint:gocyclo,cyclop // local/remote validation, bot rules and channel fan-out share one path
func (s *Service) AddChatMember(ctx context.Context, chatID, userID string) (ChatView, error) {
	if userID == "" {
		return ChatView{}, ErrUserIDRequired
	}

	chat, err := s.repos.Chats.GetChatE(ctx, chatID)
	if err != nil {
		return ChatView{}, err
	}
	if chat == nil {
		return ChatView{}, ErrChatNotFound
	}

	// Adding is the same reach as creating: a group must not become a way
	// around a block, so the owner's pair with the invitee is checked here
	// like CreateGroupChat does.
	if s.IsBlockedBetween(ctx, chat.OwnerID, userID) {
		return ChatView{}, ErrUserBlocked
	}

	remoteServer := s.remoteServerFromID(userID)
	if remoteServer != "" && remoteServer != s.cfg.Server.Domain {
		if s.fed == nil {
			return ChatView{}, ErrRemoteMember
		}
	} else {
		target, err := s.repos.Users.GetUserByIDE(ctx, userID)
		if err != nil {
			return ChatView{}, err
		}
		if target == nil {
			return ChatView{}, ErrUserNotFound
		}
		if target.IsBot {
			// Bot chats are 1-1 by design: a group bot has no bot_chats row,
			// cannot read the group, and only leaks file access. A channel is
			// the one place a bot is a first-class participant.
			if chat.Type != chatTypeChannel {
				return ChatView{}, ErrBotGroupMember
			}
		}
		_ = target
	}

	maxMembers := 0
	if chat.Type == chatTypeChannel {
		maxMembers = channelSubscriberLimit
	}
	if err := s.repos.Chats.AddChatMember(ctx, chatID, userID, maxMembers); err != nil {
		if errors.Is(err, store.ErrTooManyMembers) && chat.Type == chatTypeChannel {
			return ChatView{}, ErrChannelFull
		}
		return ChatView{}, err
	}

	// A bot added to a channel is an admin from the start: it can post and
	// manage, but it is still only added by the channel owner (enforced at
	// the transport level).
	target, err := s.repos.Users.GetUserByIDE(ctx, userID)
	if err != nil {
		return ChatView{}, err
	}
	if target != nil && target.IsBot && chat.Type == chatTypeChannel {
		if err := s.repos.Chats.SetMemberRole(ctx, chatID, userID, store.RoleAdmin); err != nil {
			return ChatView{}, err
		}
	}

	updated, err := s.repos.Chats.GetChatE(ctx, chatID)
	if err != nil {
		return ChatView{}, err
	}
	if updated == nil {
		return ChatView{}, ErrChatNotFound
	}

	view := s.ChatViewFor(ctx, updated, updated.OwnerID)
	eventView := s.EnrichChat(ctx, updated)
	for _, memberID := range updated.Members {
		s.sendEvent(memberID, sse.Event{Event: eventChatMemberAdded, Data: map[string]any{
			keyChatID: chatID,
			keyUserID: userID,
			keyChat:   eventView,
		}})
	}
	s.groupCallMembershipChanged(ctx, chatID)

	if s.fed != nil {
		if updated.RemoteServer != "" {
			// A replica must tell the owner; the owner is authoritative for
			// the membership and relays it to the other servers. Sending the
			// whole member snapshot here would let a replica remove members,
			// so only the addition is reported.
			s.queueFederation(ctx, updated.RemoteServer, "POST",
				federation.Path("groups", chatID, "members"),
				map[string]any{keyUserID: userID})
		} else {
			// Any membership change on a locally owned group goes to every
			// peer, not only when the added user is remote: a locally added
			// member must be visible to the neighbours too.
			for _, domain := range s.RelayDomains(updated) {
				s.replicateGroupMembership(ctx, updated, domain)
			}
		}
	}

	return view, nil
}

// RemoveChatMember removes a member (or lets them leave) and notifies the
// group; the removed peer also receives a chat_deleted tombstone.
//
//nolint:gocyclo,cyclop // authorization, membership removal, bot cleanup, calls and fan-out
func (s *Service) RemoveChatMember(ctx context.Context, chatID, targetUserID, actorID string) (ChatView, error) {
	before, err := s.repos.Chats.GetChatE(ctx, chatID)
	if err != nil {
		return ChatView{}, err
	}
	if before != nil && actorID != "" && actorID != targetUserID {
		if !IsMember(before, actorID) {
			return ChatView{}, ErrNotParticipant
		}
		if !CanManage(before, actorID) {
			return ChatView{}, ErrChannelRoleForbidden
		}
		// Removing an admin is a demotion; only the owner may demote admins.
		if RoleOf(before, targetUserID) == store.RoleAdmin && !CanManageAdmins(before, actorID) {
			return ChatView{}, ErrChannelRoleForbidden
		}
	}
	if before != nil && targetUserID == before.OwnerID && actorID != "" {
		return ChatView{}, ErrChannelOwnerImmutable
	}

	if err := s.repos.Chats.RemoveChatMember(ctx, chatID, targetUserID); err != nil {
		if errors.Is(err, store.ErrNotMember) {
			return ChatView{}, ErrUserNotFound
		}

		return ChatView{}, err
	}

	// A removed channel admin must take their bots' access with them: a bot
	// left in the channel would keep reading files and channel keys through
	// its owner's Bot API token.
	if before != nil && before.Type == chatTypeChannel && targetUserID != before.OwnerID {
		s.removeOwnedChannelBots(ctx, before, targetUserID)
		if before.EncryptionMode == ChannelModeE2EE && RoleOf(before, targetUserID) == store.RoleAdmin {
			if err := s.repos.Chats.SetChannelKeyRotationRequired(ctx, chatID, true); err != nil {
				log().Warn("failed to mark channel key rotation required", "chatID", chatID, "err", err)
			}
		}
	}

	updated, err := s.repos.Chats.GetChatE(ctx, chatID)
	if err != nil {
		return ChatView{}, err
	}
	if updated == nil {
		return ChatView{}, ErrChatNotFound
	}

	// A removed member must leave the SFU immediately, not when the token
	// expires. The participant_left webhook updates the count afterwards.
	// A replica's room is hosted by its owner: only the owner may evict.
	if s.livekit != nil && s.cfg != nil && s.cfg.LiveKit.Enabled {
		if call, ok := s.repos.GroupCalls.GetActiveGroupCall(ctx, chatID); ok && !s.groupCallIsReplica(call) {
			if err := s.livekit.RemoveParticipant(ctx, call.Room, targetUserID); err != nil {
				log().Warn("failed to remove the member from the group call", "room", call.Room, "user", targetUserID, "err", err)
			}
		}
	}

	view := s.ChatViewFor(ctx, updated, actorID)
	eventView := s.EnrichChat(ctx, updated)
	for _, memberID := range updated.Members {
		s.sendEvent(memberID, sse.Event{Event: eventChatMemberRemoved, Data: map[string]any{
			keyChatID: chatID,
			keyUserID: targetUserID,
			keyChat:   eventView,
			"isLeave": targetUserID == actorID,
		}})
	}

	s.sendEvent(targetUserID, sse.Event{Event: eventChatDeleted, Data: map[string]string{keyChatID: chatID}})
	s.groupCallMembershipChanged(ctx, chatID)

	if s.fed != nil && before != nil {
		// A replica has to tell the owner about a leave/removal too;
		// otherwise the owner keeps federating the group to a user who
		// left and the next membership sync re-adds them. An owned group
		// tells every member server itself.
		path := federation.Path("groups", chatID, "members", targetUserID)
		for _, domain := range s.RelayHolders(before) {
			s.queueFederation(ctx, domain, "DELETE", path, nil)
		}
	}
	return view, nil
}

// replicateGroupMembership sends the authoritative member list to one peer.
// The peer creates the replica or adds the members it is missing.
func (s *Service) replicateGroupMembership(ctx context.Context, chat *model.Chat, domain string) {
	if s.fed == nil {
		return
	}
	body := map[string]any{
		keyChatID:         chat.ID,
		keyType:           chat.Type,
		groupNameField:    chat.Name,
		"ownerId":         chat.OwnerID,
		"members":         chat.Members,
		keyDescription:    chat.Description,
		keyEncryptionMode: chat.EncryptionMode,
		keyUsername:       chat.Username,
		"createdAt":       chat.CreatedAt,
	}
	s.queueFederation(ctx, domain, "POST", federation.Path("groups"), body)
}

func (s *Service) remoteBotEncryptionMode(ctx context.Context, userID, remoteServer string) (string, bool) {
	if s.fed == nil {
		return "", false
	}
	urlStr := s.fed.URL(remoteServer, federation.Path("users", userID, "public-key"))
	data, err := s.fed.Request(ctx, http.MethodGet, urlStr, nil)
	if err != nil {
		return "", false
	}
	var body struct {
		EncryptionMode string `json:"encryptionMode"`
	}
	if err := json.Unmarshal(data, &body); err != nil {
		return "", false
	}
	return body.EncryptionMode, body.EncryptionMode != ""
}

// demoteOwnedChannelBots strips admin roles from bots belonging to a demoted
// channel admin, so losing the human role also loses the bot's key access.
func (s *Service) demoteOwnedChannelBots(ctx context.Context, chat *model.Chat, ownerID string) {
	if chat == nil || chat.Type != chatTypeChannel {
		return
	}
	bots, err := s.repos.Bots.ListBotsByOwner(ctx, ownerID)
	if err != nil {
		log().Warn("failed to load owned bots for channel demotion", "owner", ownerID, "err", err)
		return
	}
	for i := range bots {
		bot := &bots[i]
		if bot.UserID == chat.OwnerID || chat.Roles[bot.UserID] != store.RoleAdmin {
			continue
		}
		if err := s.repos.Chats.SetMemberRole(ctx, chat.ID, bot.UserID, store.RoleSubscriber); err != nil {
			log().Warn("failed to demote owned channel bot", "bot", bot.UserID, "chat", chat.ID, "err", err)
		}
	}
}

// removeOwnedChannelBots removes bots of a removed channel admin from the
// channel; leaving them as subscribers would preserve file/key access through
// the owner's Bot API token.
func (s *Service) removeOwnedChannelBots(ctx context.Context, chat *model.Chat, ownerID string) {
	if chat == nil || chat.Type != chatTypeChannel {
		return
	}
	bots, err := s.repos.Bots.ListBotsByOwner(ctx, ownerID)
	if err != nil {
		log().Warn("failed to load owned bots for channel removal", "owner", ownerID, "err", err)
		return
	}
	for i := range bots {
		bot := &bots[i]
		if bot.UserID == chat.OwnerID || !slices.Contains(chat.Members, bot.UserID) {
			continue
		}
		if err := s.repos.Chats.RemoveChatMember(ctx, chat.ID, bot.UserID); err != nil && !errors.Is(err, store.ErrNotMember) {
			log().Warn("failed to remove owned channel bot", "bot", bot.UserID, "chat", chat.ID, "err", err)
		}
	}
}
