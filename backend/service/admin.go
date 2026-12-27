package service

import (
	"context"
	"errors"
	"strconv"
	"strings"
	"time"

	"fast_chat/federation"
	"fast_chat/internal/textutil"
	"fast_chat/model"
	"fast_chat/sse"
	"fast_chat/store"
)

const (
	// maxAuditIPLen bounds the recorded client address (an IPv6 literal is
	// 39 bytes; the rest is headroom for a forwarded chain).
	maxAuditIPLen = 64
	// maxAuditUserAgentLen matches the session device column.
	maxAuditUserAgentLen = 512
	// eventUserRoleUpdated tells the target account that its admin flag
	// changed. It is separate from user_updated because the latter is a
	// profile-name event consumed by every co-member.
	eventUserRoleUpdated = "user_role_updated"
)

// userRoleEvent is the payload of eventUserRoleUpdated.
type userRoleEvent struct {
	ID      string `json:"id"`
	IsAdmin bool   `json:"isAdmin"`
}

// Admin domain errors. The transport maps them to 403/400/404.
var (
	ErrAdminRequired      = errors.New("administrator role required")
	ErrAdminSelfAction    = errors.New("cannot moderate your own account")
	ErrAdminLastAdmin     = errors.New("cannot remove the last administrator")
	ErrAdminTargetInvalid = errors.New("invalid moderation target")
	// ErrAdminDeadLetterNotFound reports a dead letter that is not in the
	// queue: already replayed, or evicted by the retention bound.
	ErrAdminDeadLetterNotFound = errors.New("federation dead letter not found")
	// ErrAdminReplayUnavailable reports a replay request on a server without
	// the federation outbox.
	ErrAdminReplayUnavailable  = errors.New("federation replay is unavailable")
	ErrMasterKeyVersionInvalid = errors.New("invalid master key version")
)

// AdminUserPage is one page of the user list.
type AdminUserPage struct {
	Users  []model.User `json:"users"`
	Total  int64        `json:"total"`
	Offset int          `json:"offset"`
	Limit  int          `json:"limit"`
}

// AdminChatPage is one page of the chat list.
type AdminChatPage struct {
	Chats  []model.Chat `json:"chats"`
	Total  int64        `json:"total"`
	Offset int          `json:"offset"`
	Limit  int          `json:"limit"`
}

// AdminBotView is a bot plus the owner data the moderation screen shows.
type AdminBotView struct {
	ID             string `json:"id"`
	Username       string `json:"username"`
	DisplayName    string `json:"displayName"`
	OwnerID        string `json:"ownerId"`
	OwnerUsername  string `json:"ownerUsername"`
	EncryptionMode string `json:"encryptionMode"`
	IsActive       bool   `json:"isActive"`
	IsMaster       bool   `json:"isMaster"`
}

// requireAdmin re-reads the role from the database instead of trusting the
// context: a demotion must take effect on the next request, not after a new
// login.
func (s *Service) requireAdmin(ctx context.Context, actorID string) error {
	actor, err := s.repos.Users.GetUserByIDE(ctx, actorID)
	if err != nil {
		return err
	}
	if actor == nil || !actor.IsAdmin || actor.Banned {
		return ErrAdminRequired
	}

	return nil
}

// configuredAdminEmail reports whether the operator listed the e-mail in
// server.admins. The comparison is on the normalized address: the config
// may carry case or whitespace the verified address never has.
func (s *Service) configuredAdminEmail(email string) bool {
	if s.cfg == nil {
		return false
	}
	email = normalizeEmail(email)
	for _, configured := range s.cfg.Server.Admins {
		if normalizeEmail(configured) == email {
			return true
		}
	}

	return false
}

// grantConfiguredAdmin hands the administrator role to the account with the
// configuration as the actor, so the change is auditable like a manual
// grant. It reports whether the role was actually granted: a demotion made
// in /admin wins over the configuration, and the caller must not assume the
// account is an administrator afterwards.
func (s *Service) grantConfiguredAdmin(ctx context.Context, userID, email string) (bool, error) {
	revoked, err := s.repos.Admin.AdminRoleRevokedInPanel(ctx, userID)
	if err != nil {
		return false, err
	}
	if revoked {
		log().Warn("configured administrator was demoted in the panel: not granting the role again", "email", email)

		return false, nil
	}
	// The grant is logged like a manual one, with the configuration as
	// the actor: a silent role change cannot be audited afterwards.
	entry := newAuditEntry("config", "user.admin", "user", userID, "granted from configuration")
	if err := s.repos.Admin.AdminSetUserAdmin(ctx, userID, true, entry); err != nil {
		return false, err
	}
	log().Info("granted the administrator role from the configuration", "email", email)

	return true, nil
}

// SyncConfiguredAdmins applies server.admins to accounts that already exist.
// Entries are e-mail addresses, not usernames: an e-mail is proven by the
// verification code before the account exists, so nobody can claim a
// configured name by registering it first. A missing account is logged; the
// registration path grants the role without waiting for a restart (see
// CompleteRegistration). Removing an entry does not demote the account;
// another administrator can revoke the role in /admin.
func (s *Service) SyncConfiguredAdmins(ctx context.Context) error {
	if s.cfg == nil {
		return nil
	}
	for _, configured := range s.cfg.Server.Admins {
		email := normalizeEmail(configured)
		user, lookupErr := s.repos.Users.GetUserByEmailE(ctx, email)
		if lookupErr != nil {
			log().Error("failed to load configured administrator", "email", email, "err", lookupErr)
			continue
		}
		if user == nil {
			log().Warn("configured administrator has no account yet", "email", email)
			continue
		}
		if user.IsAdmin {
			continue
		}
		if _, err := s.grantConfiguredAdmin(ctx, user.ID, email); err != nil {
			return err
		}
	}

	return nil
}

// mapAdminStoreError translates the store sentinels into the service errors
// the transport maps to 404/409. The store and the service define their own
// sentinels, and errors.Is does not compare them across packages.
func mapAdminStoreError(err error) error {
	switch {
	case err == nil:
		return nil
	case errors.Is(err, store.ErrUserNotFound), errors.Is(err, store.ErrBotNotFound):
		return ErrUserNotFound
	case errors.Is(err, store.ErrChatNotFound):
		return ErrChatNotFound
	case errors.Is(err, store.ErrMessageNotFound):
		return ErrMessageNotFound
	case errors.Is(err, store.ErrLastAdmin):
		return ErrAdminLastAdmin
	case errors.Is(err, store.ErrFederationDeadLetterNotFound):
		return ErrAdminDeadLetterNotFound
	default:
		return err
	}
}

func newAuditEntry(actorID, action, targetType, targetID, detail string) *model.AdminAuditLog {
	return &model.AdminAuditLog{
		ActorID:    actorID,
		Action:     action,
		TargetType: targetType,
		TargetID:   targetID,
		Detail:     detail,
	}
}

// AuditRequest is the request metadata recorded in the moderation log: an
// action performed through a stolen administrator session must be
// attributable to a device, not only to the account.
type AuditRequest struct {
	IP        string
	UserAgent string
}

type auditRequestContextKey struct{}

// WithAuditRequest attaches request metadata to the context. The transport
// calls it once per request; the audit entries read it when they are written.
func WithAuditRequest(ctx context.Context, req AuditRequest) context.Context {
	return context.WithValue(ctx, auditRequestContextKey{}, req)
}

func auditRequestFrom(ctx context.Context) AuditRequest {
	if req, ok := ctx.Value(auditRequestContextKey{}).(AuditRequest); ok {
		return req
	}

	return AuditRequest{}
}

// auditEntry builds an audit row carrying the request metadata of the context.
func auditEntry(ctx context.Context, actorID, action, targetType, targetID, detail string) *model.AdminAuditLog {
	entry := newAuditEntry(actorID, action, targetType, targetID, detail)
	meta := auditRequestFrom(ctx)

	entry.IP = textutil.TruncateUTF8(strings.TrimSpace(meta.IP), maxAuditIPLen)
	// The user agent is attacker-controlled: bound it so a single moderation
	// action cannot write an arbitrarily long row.
	entry.UserAgent = textutil.TruncateUTF8(meta.UserAgent, maxAuditUserAgentLen)

	return entry
}

// chatDetail records what was deleted: the row is gone afterwards, and
// without the type and name the audit entry cannot tell a group from a
// moderation-deleted private chat.
func chatDetail(chat *model.Chat) string {
	name := chat.Name
	if name == "" {
		name = chat.ID
	}

	return "type=" + chat.Type + " name=" + textutil.TruncateUTF8(name, 120)
}

// AdminListUsers returns a page of accounts. The role check happens in the
// service, so a transport mistake cannot expose the list.
func (s *Service) AdminListUsers(ctx context.Context, actorID, query string, limit, offset int) (AdminUserPage, error) {
	if err := s.requireAdmin(ctx, actorID); err != nil {
		return AdminUserPage{}, err
	}

	users, total, err := s.repos.Admin.AdminListUsers(ctx, query, limit, offset)
	if err != nil {
		return AdminUserPage{}, err
	}

	return AdminUserPage{Users: users, Total: total, Offset: max(offset, 0), Limit: max(limit, 0)}, nil
}

// AdminSetUserAdmin promotes or demotes an account.
func (s *Service) AdminSetUserAdmin(ctx context.Context, actorID, targetID string, admin bool) error {
	if err := s.requireAdmin(ctx, actorID); err != nil {
		return err
	}
	if targetID == actorID && !admin {
		return ErrAdminSelfAction
	}

	target, err := s.repos.Admin.AdminGetUser(ctx, targetID)
	if err != nil {
		return mapAdminStoreError(err)
	}
	if target.IsBot {
		return ErrAdminTargetInvalid
	}

	entry := auditEntry(ctx, actorID, "user.admin", "user", targetID,
		map[bool]string{true: "granted", false: "revoked"}[admin])
	if err := s.repos.Admin.AdminSetUserAdmin(ctx, targetID, admin, entry); err != nil {
		return mapAdminStoreError(err)
	}
	// A signed-in client must not keep rendering an admin panel (or hide the
	// menu item) after the opposite role change. The event is scoped to the
	// target; other members have no reason to learn the role.
	s.sendEvent(targetID, sse.Event{
		Event: eventUserRoleUpdated,
		Data:  userRoleEvent{ID: targetID, IsAdmin: admin},
	})

	return nil
}

// AdminResetUserKeyVersion lets an administrator recover an account whose
// published E2EE key version got stuck (for example at the upper bound).
func (s *Service) AdminResetUserKeyVersion(ctx context.Context, actorID, targetID string, version int) error {
	if err := s.requireAdmin(ctx, actorID); err != nil {
		return err
	}
	if version < 1 || version > 1<<31-1 {
		return ErrMasterKeyVersionInvalid
	}
	target, err := s.repos.Admin.AdminGetUser(ctx, targetID)
	if err != nil {
		return mapAdminStoreError(err)
	}
	if target.IsBot {
		return ErrAdminTargetInvalid
	}
	entry := auditEntry(ctx, actorID, "user.key_reset", "user", targetID, strconv.Itoa(version))
	if err := s.repos.Admin.AdminResetUserKeyVersion(ctx, targetID, version, entry); err != nil {
		return mapAdminStoreError(err)
	}
	return nil
}

// AdminPatchUser applies role and ban changes atomically. The self-action and
// target validation match the single-field endpoints; the store transaction
// guarantees both fields commit or neither does.
func (s *Service) AdminPatchUser(ctx context.Context, actorID, targetID string, isAdmin, banned *bool) error {
	if err := s.requireAdmin(ctx, actorID); err != nil {
		return err
	}
	if targetID == actorID && ((isAdmin != nil && !*isAdmin) || (banned != nil && *banned)) {
		return ErrAdminSelfAction
	}
	if isAdmin == nil && banned == nil {
		return nil
	}
	target, err := s.repos.Admin.AdminGetUser(ctx, targetID)
	if err != nil {
		return mapAdminStoreError(err)
	}
	if target.IsBot {
		return ErrAdminTargetInvalid
	}
	var adminEntry, banEntry *model.AdminAuditLog
	finalAdmin := target.IsAdmin
	if isAdmin != nil {
		finalAdmin = *isAdmin
		adminEntry = auditEntry(ctx, actorID, "user.admin", "user", targetID,
			map[bool]string{true: "granted", false: "revoked"}[*isAdmin])
	}
	if banned != nil {
		banEntry = auditEntry(ctx, actorID, "user.ban", "user", targetID,
			map[bool]string{true: "banned", false: "unbanned"}[*banned])
	}
	if err := s.repos.Admin.AdminPatchUser(ctx, targetID, isAdmin, banned, adminEntry, banEntry); err != nil {
		return mapAdminStoreError(err)
	}
	if isAdmin != nil {
		s.sendEvent(targetID, sse.Event{Event: eventUserRoleUpdated, Data: userRoleEvent{ID: targetID, IsAdmin: finalAdmin}})
	}
	if banned != nil && *banned {
		if s.hub != nil {
			s.hub.CloseUserSessions(targetID)
		}
		s.kickBannedFromGroupCalls(ctx, targetID)
	}
	return nil
}

// AdminSetUserBanned bans or unbans an account. A ban also revokes the
// account's sessions inside the same transaction.
func (s *Service) AdminSetUserBanned(ctx context.Context, actorID, targetID string, banned bool) error {
	if err := s.requireAdmin(ctx, actorID); err != nil {
		return err
	}
	if targetID == actorID && banned {
		return ErrAdminSelfAction
	}

	target, err := s.repos.Admin.AdminGetUser(ctx, targetID)
	if err != nil {
		return mapAdminStoreError(err)
	}
	if target.IsBot {
		return ErrAdminTargetInvalid
	}

	entry := auditEntry(ctx, actorID, "user.ban", "user", targetID,
		map[bool]string{true: "banned", false: "unbanned"}[banned])
	if err := s.repos.Admin.AdminSetUserBanned(ctx, targetID, banned, entry); err != nil {
		return mapAdminStoreError(err)
	}
	if banned {
		if s.hub != nil {
			// The REST session is gone, but an SSE stream already bound to it
			// would keep delivering message events until it expired.
			s.hub.CloseUserSessions(targetID)
		}
		s.kickBannedFromGroupCalls(ctx, targetID)
	}

	return nil
}

// kickBannedFromGroupCalls removes a banned user from every local active room.
// A ban does not remove chat membership, so the webhook prune would never
// evict them; their LiveKit JWT stays valid for up to two hours otherwise.
func (s *Service) kickBannedFromGroupCalls(ctx context.Context, userID string) {
	if s.livekit == nil || s.cfg == nil || !s.cfg.LiveKit.Enabled {
		return
	}
	activeCalls, err := s.repos.GroupCalls.ActiveGroupCalls(ctx)
	if err != nil {
		log().Warn("failed to list active group calls for a ban", "user", userID, "err", err)

		return
	}
	for i := range activeCalls {
		call := &activeCalls[i]
		if s.groupCallIsReplica(call) {
			continue
		}
		if err := s.livekit.RemoveParticipant(ctx, call.Room, userID); err != nil {
			log().Warn("failed to remove a banned user from a group call", "room", call.Room, "user", userID, "err", err)
		}
	}
}

// AdminListChats pages through every chat, including federated replicas.
func (s *Service) AdminListChats(ctx context.Context, actorID, query string, limit, offset int) (AdminChatPage, error) {
	if err := s.requireAdmin(ctx, actorID); err != nil {
		return AdminChatPage{}, err
	}

	chats, total, err := s.repos.Admin.AdminListChats(ctx, query, limit, offset)
	if err != nil {
		return AdminChatPage{}, err
	}

	return AdminChatPage{Chats: chats, Total: total, Offset: max(offset, 0), Limit: max(limit, 0)}, nil
}

// AdminDeleteChat removes a chat and notifies its members like a regular
// owner deletion does.
func (s *Service) AdminDeleteChat(ctx context.Context, actorID, chatID string) error {
	if err := s.requireAdmin(ctx, actorID); err != nil {
		return err
	}

	chat, err := s.repos.Chats.GetChatE(ctx, chatID)
	if err != nil {
		return err
	}
	if chat == nil {
		return ErrChatNotFound
	}

	// DeleteChat is owner-facing and refuses private chats; moderation must
	// be able to remove any chat type, so the store-level admin path is used
	// and the federation fan-out is repeated here.
	//
	// A replica owes the owner the notification; otherwise the next catch-up
	// would bring the chat back.
	var domains []string
	if s.fed != nil {
		domains = s.RelayHolders(chat)
	}

	entry := auditEntry(ctx, actorID, "chat.delete", "chat", chatID, chatDetail(chat))
	activeCall, hadActiveCall := s.repos.GroupCalls.GetActiveGroupCall(ctx, chatID)
	if err := s.repos.Admin.DeleteChatAsAdmin(ctx, chatID, entry); err != nil {
		return mapAdminStoreError(err)
	}
	// Close the SFU room only after the database commit succeeded: a failed
	// delete must not kill a call of a chat that still exists.
	if hadActiveCall && !s.groupCallIsReplica(activeCall) &&
		s.livekit != nil && s.cfg != nil && s.cfg.LiveKit.Enabled {

		if err := s.livekit.CloseRoom(ctx, activeCall.Room); err != nil {
			log().Warn("failed to close the group call room", "room", activeCall.Room, "err", err)
		}
	}

	groupPath := federation.Path("groups", chatID)
	for _, domain := range domains {
		// Durable queue, like the owner path: a slow or disconnected peer
		// must not lose the deletion when the admin closes the browser.
		s.queueFederation(ctx, domain, "DELETE", groupPath, nil)
	}
	for _, memberID := range chat.Members {
		s.sendEvent(memberID, sse.Event{Event: eventChatDeleted, Data: map[string]string{keyChatID: chatID}})
	}

	return nil
}

// AdminListMessages returns the newest messages of one chat.
func (s *Service) AdminListMessages(ctx context.Context, actorID, chatID string, limit int, before string) ([]model.Message, string, bool, error) {
	if err := s.requireAdmin(ctx, actorID); err != nil {
		return nil, "", false, err
	}
	chat, err := s.repos.Chats.GetChatE(ctx, chatID)
	if err != nil {
		return nil, "", false, err
	}
	if chat == nil {
		return nil, "", false, ErrChatNotFound
	}
	// GORM treats a negative limit as "no limit", which would return the
	// whole chat; the admin page pages explicitly, so clamp it.
	if limit <= 0 || limit > 100 {
		limit = 50
	}

	return s.repos.Messages.GetMessagesPaginatedE(ctx, chatID, limit, before)
}

// AdminDeleteMessage removes a message regardless of its author.
func (s *Service) AdminDeleteMessage(ctx context.Context, actorID, chatID, messageID string) error {
	if err := s.requireAdmin(ctx, actorID); err != nil {
		return err
	}

	chat, err := s.repos.Chats.GetChatE(ctx, chatID)
	if err != nil {
		return err
	}
	if chat == nil {
		return ErrChatNotFound
	}
	if _, err := s.repos.Messages.GetMessage(ctx, chatID, messageID); err != nil {
		return ErrMessageNotFound
	}
	entry := auditEntry(ctx, actorID, "message.delete", "message", messageID, "chat="+chatID)
	if err := s.repos.Admin.DeleteMessageAsAdmin(ctx, chatID, messageID, entry); err != nil {
		return mapAdminStoreError(err)
	}

	// Moderation is not local: the peer that hosts the chat (or every peer in
	// a locally owned group) must delete the same message, otherwise it stays
	// visible on the other server and returns with the next catch-up.
	if s.fed != nil {
		path := federation.MessagePath(chatID, "", messageID)
		for _, domain := range s.RelayHolders(chat) {
			s.queueFederation(ctx, domain, "DELETE", path, nil)
		}
	}

	for _, memberID := range chat.Members {
		s.sendEvent(memberID, sse.Event{Event: eventMessageDeleted, Data: map[string]string{keyChatID: chatID, keyMessageID: messageID}})
	}

	return nil
}

// AdminListBots returns every bot with its owner.
func (s *Service) AdminListBots(ctx context.Context, actorID string) ([]AdminBotView, error) {
	if err := s.requireAdmin(ctx, actorID); err != nil {
		return nil, err
	}

	bots, err := s.repos.Admin.AdminListBots(ctx)
	if err != nil {
		return nil, err
	}
	out := make([]AdminBotView, 0, len(bots))
	for idx := range bots {
		user, err := s.repos.Users.GetUserByIDE(ctx, bots[idx].UserID)
		if err != nil {
			return nil, err
		}
		if user == nil {
			continue
		}
		owner, err := s.repos.Users.GetUserByIDE(ctx, bots[idx].OwnerID)
		if err != nil {
			return nil, err
		}
		ownerName := bots[idx].OwnerID
		if owner != nil {
			ownerName = owner.Username
		}
		out = append(out, AdminBotView{
			ID: user.ID, Username: user.Username, DisplayName: user.DisplayName,
			OwnerID: bots[idx].OwnerID, OwnerUsername: ownerName,
			EncryptionMode: bots[idx].EncryptionMode,
			IsActive:       bots[idx].IsActive, IsMaster: bots[idx].IsMaster,
		})
	}

	return out, nil
}

// AdminSetBotActive enables or disables a bot. A disabled bot rejects every
// Bot API call until an admin enables it again; the owner cannot switch a bot
// off, only delete it.
func (s *Service) AdminSetBotActive(ctx context.Context, actorID, botUserID string, active bool) error {
	if err := s.requireAdmin(ctx, actorID); err != nil {
		return err
	}
	bot, err := s.repos.Bots.GetBotE(ctx, botUserID)
	if err != nil {
		return err
	}
	if bot == nil {
		return ErrUserNotFound
	}
	entry := auditEntry(ctx, actorID, "bot.active", "bot", botUserID,
		map[bool]string{true: "enabled", false: "disabled"}[active])

	return mapAdminStoreError(s.repos.Bots.SetBotActive(ctx, botUserID, active, entry))
}

// AdminListFederationPeers returns the peers this instance has data from.
func (s *Service) AdminListFederationPeers(ctx context.Context, actorID string) ([]string, error) {
	if err := s.requireAdmin(ctx, actorID); err != nil {
		return nil, err
	}

	return s.repos.Admin.AdminFederationPeers(ctx)
}

// AdminDeadLetterView is one dropped federation operation the outbox gave
// up on, as the operator sees it. It carries no retry control: resending is
// a manual operator action outside this endpoint's scope.
type AdminDeadLetterView struct {
	ID        string    `json:"id"`
	Peer      string    `json:"peer"`
	Method    string    `json:"method"`
	Path      string    `json:"path"`
	Attempts  int       `json:"attempts"`
	Reason    string    `json:"reason"`
	DroppedAt time.Time `json:"droppedAt"`
}

// AdminDeadLettersPage is the read-only dead-letter listing: the inspectable
// operations plus the overflow counter of entries evicted by the bound.
type AdminDeadLettersPage struct {
	Items           []AdminDeadLetterView `json:"items"`
	DroppedOverflow int                   `json:"droppedOverflow"`
}

// deadLetterOverflow is the optional counter of the federation client: the
// number of in-memory entries evicted by its bound. The listing itself reads
// the durable queue, which outlives the process.
type deadLetterOverflow interface {
	DeadLetterDropped() int
}

// federationReplayer is the optional enqueue path of the federation client: a
// stored operation is already serialized, so it is queued as is instead of
// being marshaled again.
type federationReplayer interface {
	EnqueueRaw(ctx context.Context, remoteServer, method, path string, body []byte)
}

// AdminListFederationDeadLetters returns the operations the federation outbox
// gave up on, newest first. Read-only: it never reorders, retries or drops the
// queue.
func (s *Service) AdminListFederationDeadLetters(ctx context.Context, actorID string) (AdminDeadLettersPage, error) {
	if err := s.requireAdmin(ctx, actorID); err != nil {
		return AdminDeadLettersPage{}, err
	}

	letters, err := s.repos.Federation.ListFederationDeadLetters(ctx, 0)
	if err != nil {
		return AdminDeadLettersPage{}, err
	}

	page := AdminDeadLettersPage{Items: make([]AdminDeadLetterView, 0, len(letters))}
	for i := range letters {
		letter := &letters[i]
		page.Items = append(page.Items, AdminDeadLetterView{
			ID:        letter.ID,
			Peer:      letter.RemoteServer,
			Method:    letter.Method,
			Path:      letter.Path,
			Attempts:  letter.Attempts,
			Reason:    letter.Reason,
			DroppedAt: letter.DroppedAt,
		})
	}

	if counter, ok := s.fed.(deadLetterOverflow); ok {
		page.DroppedOverflow = counter.DeadLetterDropped()
	}

	return page, nil
}

// AdminReplayFederationDeadLetter puts a dropped operation back into the
// outbox, so the worker retries it from scratch, and removes it from the
// dead-letter queue. The replay is an operator decision: the queue gave up
// because the peer kept refusing the operation, and the operator vouches that
// the cause is gone.
func (s *Service) AdminReplayFederationDeadLetter(ctx context.Context, actorID, letterID string) error {
	if err := s.requireAdmin(ctx, actorID); err != nil {
		return err
	}

	if _, ok := s.fed.(federationReplayer); !ok {
		return ErrAdminReplayUnavailable
	}
	op, err := s.repos.Federation.ReplayFederationDeadLetter(ctx, letterID)
	if err != nil {
		return mapAdminStoreError(err)
	}
	if waker, ok := s.fed.(interface{ WakeOutbox() }); ok {
		waker.WakeOutbox()
	}

	entry := auditEntry(ctx, actorID, "federation.dead_letter.replay", "federation_dead_letter", letterID,
		op.RemoteServer+" "+op.Method+" "+op.Path)
	if err := s.repos.Admin.AddAdminAudit(ctx, entry); err != nil {
		log().Warn("failed to record the dead-letter replay", "letterID", letterID, "err", err)
	}

	return nil
}

// AdminListAudit returns the newest audit entries.
func (s *Service) AdminListAudit(ctx context.Context, actorID string, limit int) ([]model.AdminAuditLog, error) {
	if err := s.requireAdmin(ctx, actorID); err != nil {
		return nil, err
	}

	return s.repos.Admin.AdminListAudit(ctx, limit)
}
