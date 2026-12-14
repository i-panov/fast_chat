package service

import "fast_chat/model"

// channelAuthorVisible reports whether the viewer may see who authored a post
// in an E2EE channel. Only the owner and admins may; subscribers receive the
// anonymous post and must not learn the author from the API either.
func channelAuthorVisible(chat *model.Chat, viewerID string) bool {
	if chat == nil || chat.Type != chatTypeChannel || chat.EncryptionMode != ChannelModeE2EE {
		return true
	}

	return CanPost(chat, viewerID)
}

// maskChannelMessageForViewer removes the author fields from a channel post
// for a subscriber. The original pointer is returned unchanged when the viewer
// may see the author (or the chat is not an encrypted channel).
func maskChannelMessageForViewer(chat *model.Chat, viewerID string, msg *model.Message) *model.Message {
	if msg == nil || channelAuthorVisible(chat, viewerID) {
		return msg
	}

	copyMsg := *msg
	copyMsg.FromID = ""
	copyMsg.FromNick = ""
	if msg.ReplyTo != nil {
		reply := *msg.ReplyTo
		reply.FromNick = ""
		copyMsg.ReplyTo = &reply
	}
	if msg.GroupCall != nil {
		call := *msg.GroupCall
		call.StartedBy = ""
		copyMsg.GroupCall = &call
	}

	return &copyMsg
}

func maskChannelThreadForViewer(chat *model.Chat, viewerID string, thread *model.Thread) *model.Thread {
	if thread == nil || channelAuthorVisible(chat, viewerID) {
		return thread
	}
	hidden := *thread
	hidden.ParentMessageFrom = ""

	return &hidden
}

func maskChannelLastMessageForViewer(
	chat *model.Chat,
	viewerID string,
	last *model.LastMessage,
) *model.LastMessage {

	if last == nil || channelAuthorVisible(chat, viewerID) {
		return last
	}
	hidden := *last
	hidden.FromID = ""

	return &hidden
}
