package federation

import (
	"net/url"
	"strings"
)

// Path builds the request path of a federation operation from its segments.
// Every segment is escaped as a single path segment: identifiers are chosen by
// the sending side (a message id by its client, a chat id by the owning
// server), and an unescaped "?", "/" or "#" would retarget the request on the
// peer. Static words such as "chats" or "messages" pass through unchanged.
func Path(segments ...string) string {
	var path strings.Builder
	path.WriteString("/api/federated")

	for _, segment := range segments {
		path.WriteByte('/')
		path.WriteString(url.PathEscape(segment))
	}

	return path.String()
}

// ChatMessagesPath returns the path of the message collection of a chat. A
// thread message lives under its thread, everything else under the chat.
func ChatMessagesPath(chatID, threadID string) string {
	if threadID != "" {
		return Path("chats", chatID, "threads", threadID, "messages")
	}

	return Path("chats", chatID, "messages")
}

// MessagePath returns the path of an operation on one message (an edit or a
// deletion).
func MessagePath(chatID, threadID, messageID string) string {
	return ChatMessagesPath(chatID, threadID) + "/" + url.PathEscape(messageID)
}
