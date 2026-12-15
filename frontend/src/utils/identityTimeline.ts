import { samePublicKey } from "../e2ee/crypto.ts";
import type { Message } from "../types/api.ts";

// IdentityChangeEvent marks the first message a sender wrote under a new
// signing identity. It is derived from the decrypted payload, so the notice
// survives reloads and is visible on any device that has the history.
export interface IdentityChangeEvent {
	fromId: string;
	nick: string;
	createdAt: string;
	identityKey: string;
	previousIdentityKey: string;
}

// collectIdentityChangeEvents maps the id of the first message written with a
// changed signing key to the event describing that change. A sender with
// several consecutive messages under the new key produces one event. Senders
// are tracked separately so a change in a group chat is attributed correctly.
export function collectIdentityChangeEvents(
	messages: Message[],
): Map<string, IdentityChangeEvent> {
	const lastKeyBySender = new Map<string, string>();
	const events = new Map<string, IdentityChangeEvent>();
	for (const message of messages) {
		const identityKey = message.senderIdentityKey;
		if (
			message.fromId === "" ||
			// Anonymous channel posts expose the author only to admins, and the
			// server reports the channel owner as fromId for every admin post.
			// Comparing admin identities under one fromId would fabricate
			// changes whenever another admin posts.
			message.channelAuthorId !== undefined ||
			identityKey === undefined ||
			identityKey === ""
		) {
			continue;
		}
		const previousKey = lastKeyBySender.get(message.fromId);
		if (previousKey !== undefined && !samePublicKey(previousKey, identityKey)) {
			events.set(message.id, {
				fromId: message.fromId,
				nick: message.fromNick,
				createdAt: message.createdAt,
				identityKey,
				previousIdentityKey: previousKey,
			});
		}
		lastKeyBySender.set(message.fromId, identityKey);
	}
	return events;
}
