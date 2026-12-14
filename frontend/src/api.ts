// The API client lives in ./api/ (domain modules); this module only
// re-exports the public surface so existing importers keep working.

export type {
	AdminAuditEntry,
	AdminBot,
	AdminChat,
	AdminChatPage,
	AdminUser,
	AdminUserPage,
	FederationPolicy,
	PeerKey,
} from "./api/admin.ts";
export {
	adminDeleteChat,
	adminDeleteMessage,
	adminDeletePeerKey,
	adminGetFederationPolicy,
	adminListAudit,
	adminListBots,
	adminListChats,
	adminListFederationPeers,
	adminListMessages,
	adminListPeerKeys,
	adminListUsers,
	adminPatchBot,
	adminPatchUser,
	adminRotatePeerKey,
	adminSetFederationPolicy,
} from "./api/admin.ts";
export type { DevicePayload } from "./api/auth.ts";
export {
	completeRegistration,
	getSessions,
	logoutAllSessions,
	refreshToken,
	revokeDeviceSession,
	revokeSession,
	sendCode,
	sseAuth,
	verifyCode,
} from "./api/auth.ts";
export {
	acceptCall,
	getChatGroupCall,
	getCurrentCall,
	getGroupCall,
	getGroupCallKey,
	getIceServers,
	hangupCall,
	hangupCallOnLeave,
	joinGroupCall,
	putGroupCallKey,
	rejectCall,
	sendCallIce,
	startCall,
} from "./api/calls.ts";
export {
	addChatMember,
	createChat,
	deleteChat,
	getChatInfo,
	pinChat,
	removeChatMember,
	unpinChat,
	updateChat,
	uploadChatAvatar,
} from "./api/chats.ts";
export { ApiError } from "./api/client.ts";
export { fileExistsByHash, uploadFile } from "./api/files.ts";
export type {
	EditMessageParams,
	GetMessagesQuery,
	SendMessageParams,
} from "./api/messages.ts";
export {
	addMessageReaction,
	createThread,
	deleteMessage,
	editMessage,
	getMessages,
	getPinnedMessages,
	getThreadMessages,
	getThreads,
	markMessagesRead,
	pinMessage,
	removeMessageReaction,
	sendMessage,
	sendTyping,
	unpinMessage,
} from "./api/messages.ts";
export {
	blockUser,
	deleteKeyBackup,
	getBlockedUsers,
	getConfig,
	getKeyBackup,
	getMyProfile,
	getPublicKey,
	getSync,
	getVapidPublicKey,
	pressBotCallback,
	searchUsers,
	setKeyBackup,
	subscribePush,
	unblockUser,
	updateProfile,
	uploadPublicKey,
	uploadUserAvatar,
} from "./api/misc.ts";
