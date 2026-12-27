package service

import (
	"context"
	"errors"
	"time"

	"fast_chat/federation"
	"fast_chat/internal/ids"
	"fast_chat/model"
	"fast_chat/sse"
	"fast_chat/store"
)

// GetThreadMessages returns a page of thread messages with files attached.
// Storage failures propagate like in GetMessages.
func (s *Service) GetThreadMessages(ctx context.Context, threadID, userID string, limit int, before string) ([]model.Message, string, error) {
	messages, nextCursor, _, err := s.repos.Threads.GetThreadMessagesPaginatedE(ctx, threadID, limit, before)
	if err != nil {
		return nil, "", err
	}

	if thread, err := s.repos.Threads.GetThreadE(ctx, threadID); err == nil {
		chat, err := s.repos.Chats.GetChatE(ctx, thread.ChatID)
		if err != nil {
			return nil, "", err
		}
		if chat != nil {
			for i := range messages {
				masked := maskChannelMessageForViewer(chat, userID, &messages[i])
				if masked != &messages[i] {
					messages[i] = *masked
				}
			}
		}
	}

	if len(messages) > 0 {
		filesByMsg, err := s.repos.Messages.GetMessageFilesBatch(ctx, messageIDsOf(messages))
		if err == nil {
			for i := range messages {
				messages[i].Files = filesByMsg[messages[i].ID]
			}
		}
		s.attachReactions(ctx, messages, userID)
	}

	return messages, nextCursor, nil
}

// CreateThread validates the parent message and creates a thread, broadcasting
// thread_created to every chat member.
func (s *Service) CreateThread(ctx context.Context, chat *model.Chat, chatID, messageID, viewerID string) (*model.Thread, error) {
	msg, err := s.repos.Messages.GetMessage(ctx, chatID, messageID)
	if err != nil {
		return nil, ErrMessageNotFound
	}

	// A message that already lives inside a thread cannot parent another
	// thread.
	if msg.Kind == model.MessageKindGroupCall {
		return nil, store.ErrSystemMessageReadOnly
	}
	if msg.ThreadID != "" {
		return nil, ErrThreadOnThread
	}

	if _, err := s.repos.Threads.GetThreadByParentMessageE(ctx, chatID, messageID); err == nil {
		return nil, ErrThreadAlreadyExists
	} else if !errors.Is(err, store.ErrThreadNotFound) {
		return nil, err
	}

	thread, err := s.repos.Threads.CreateThread(ctx, chatID, messageID, msg.Text, msg.FromNick)
	if err != nil {
		return nil, err
	}

	for _, memberID := range chat.Members {
		masked := maskChannelThreadForViewer(chat, memberID, thread)
		s.sendEvent(memberID, sse.Event{Event: eventThreadCreated, Data: masked})
	}
	s.RelayThreadCreated(ctx, chat, thread, "")

	return maskChannelThreadForViewer(chat, viewerID, thread), nil
}

// GetThreads returns all threads for a chat, with the parent author masked
// for subscribers of an encrypted channel.
func (s *Service) GetThreads(ctx context.Context, chatID, viewerID string) []model.Thread {
	threads := s.repos.Threads.GetThreadsForChat(ctx, chatID)
	chat, err := s.repos.Chats.GetChatE(ctx, chatID)
	if err != nil {
		log().Warn("failed to load chat for thread masking", "chatID", chatID, "err", err)

		return threads
	}
	if chat == nil {
		return threads
	}
	for i := range threads {
		threads[i] = *maskChannelThreadForViewer(chat, viewerID, &threads[i])
	}

	return threads
}

// FederatedThread describes a thread creation relayed by a peer.
type FederatedThread struct {
	Peer              string
	ID                string
	ParentMessageID   string
	ParentMessageText string
	ParentMessageFrom string
	CreatedAt         time.Time
}

// ApplyFederatedThread creates the replica of a thread a peer reported. The
// parent message must already be present (the relay always follows it); a
// mismatch is retried rather than turning into a permanent dangling thread.
func (s *Service) ApplyFederatedThread(ctx context.Context, chat *model.Chat, in *FederatedThread) (*model.Thread, error) {
	if chat == nil || in.ID == "" || in.ParentMessageID == "" {
		return nil, ErrThreadNotFound
	}

	// Both ids become path segments of the relays that follow; an id that
	// cannot be one is refused for good rather than retried.
	if !ids.ValidOpaqueID(in.ID) || !ids.ValidOpaqueID(in.ParentMessageID) {
		return nil, ErrFederatedIDInvalid
	}

	parent, err := s.repos.Messages.GetMessage(ctx, chat.ID, in.ParentMessageID)
	if err != nil {
		return nil, ErrMessageNotFound
	}

	createdAt := in.CreatedAt
	if createdAt.IsZero() || createdAt.After(time.Now().UTC()) {
		createdAt = time.Now().UTC()
	}

	thread := &model.Thread{
		ID:                in.ID,
		ChatID:            chat.ID,
		ParentMessageID:   in.ParentMessageID,
		ParentMessageText: parent.Text,
		ParentMessageFrom: parent.FromNick,
		CreatedAt:         createdAt,
	}
	created, err := s.repos.Threads.UpsertRemoteThread(ctx, thread)
	if err != nil {
		return nil, err
	}
	if created {
		for _, memberID := range chat.Members {
			masked := maskChannelThreadForViewer(chat, memberID, thread)
			s.sendEvent(memberID, sse.Event{Event: eventThreadCreated, Data: masked})
		}
	}

	// On the owner server the thread must reach the other member servers.
	s.RelayThreadCreated(ctx, chat, thread, in.Peer)

	return thread, nil
}

// RelayThreadCreated forwards a thread creation to the other servers that
// hold the chat. exceptPeer skips the server the event came from.
func (s *Service) RelayThreadCreated(
	ctx context.Context,
	chat *model.Chat,
	thread *model.Thread,
	exceptPeer string,
) {

	if s == nil || s.cfg == nil || s.fed == nil || chat == nil || thread == nil {
		return
	}

	body := map[string]any{
		"id":                thread.ID,
		"parentMessageId":   thread.ParentMessageID,
		"parentMessageText": thread.ParentMessageText,
		"parentMessageFrom": thread.ParentMessageFrom,
		"createdAt":         thread.CreatedAt,
	}
	path := federation.Path("chats", chat.ID, "threads")

	for _, domain := range s.RelayHolders(chat, exceptPeer) {
		s.queueFederation(ctx, domain, "POST", path, body)
	}
}

// ensureFederatedThread recreates the thread row of an inbound thread message
// when the separate creation event was missed. The thread id is derived from
// the parent message, so the parent can be found without extra metadata; an
// older random id falls back to a row with an unresolved parent instead of
// dropping the message.
func (s *Service) ensureFederatedThread(ctx context.Context, chat *model.Chat, threadID, parentID string, createdAt time.Time) error {
	if threadID == "" {
		return nil
	}
	if existing, ok := s.repos.Threads.GetThread(ctx, threadID); ok {
		if existing.ChatID != chat.ID {
			return ErrThreadNotFound
		}
		return nil
	}

	if parentID == "" {
		parentID = threadID
	}
	parentText, parentFrom := "", ""
	if parent, err := s.repos.Messages.GetMessage(ctx, chat.ID, parentID); err == nil {
		parentText = parent.Text
		parentFrom = parent.FromNick
	}
	if createdAt.IsZero() || createdAt.After(time.Now().UTC()) {
		createdAt = time.Now().UTC()
	}

	thread := &model.Thread{
		ID:                threadID,
		ChatID:            chat.ID,
		ParentMessageID:   parentID,
		ParentMessageText: parentText,
		ParentMessageFrom: parentFrom,
		CreatedAt:         createdAt,
	}
	created, err := s.repos.Threads.UpsertRemoteThread(ctx, thread)
	if err != nil {
		return err
	}
	if created {
		for _, memberID := range chat.Members {
			masked := maskChannelThreadForViewer(chat, memberID, thread)
			s.sendEvent(memberID, sse.Event{Event: eventThreadCreated, Data: masked})
		}
	}

	return nil
}
