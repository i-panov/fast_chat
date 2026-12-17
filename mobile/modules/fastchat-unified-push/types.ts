export type NativePushEndpoint = {
	url: string;
	pubKey: string | null;
	auth: string | null;
	distributor?: string | null;
};

export type MessagePayload = {
	title: string;
	body: string;
	tag: string;
	chatId: string;
	messageId: string;
	threadId: string;
	callId: string;
	callKind: string;
	chatName: string;
	fromId: string;
	fromNick: string;
};

export type RegistrationFailedPayload = {
	type: "registrationFailed";
	reason: string | null;
};

export type UnifiedPushEvents =
	| RegistrationFailedPayload
	| { type: "unregistered" };
