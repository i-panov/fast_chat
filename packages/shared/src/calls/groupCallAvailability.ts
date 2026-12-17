import type { Chat } from "../types/api.ts";

export type GroupCallUnavailableReason = "bot" | "livekit" | null;

// groupCallAvailability mirrors the server rule: a local group needs the
// local SFU, a federated group is hosted by its owner and only needs the
// proxy. Bots never participate.
export function groupCallAvailability(
	chat: Chat | undefined,
	livekitEnabled: boolean,
): {
	available: boolean;
	active: boolean;
	reason: GroupCallUnavailableReason;
} {
	if (chat === undefined) {
		return { available: false, active: false, reason: null };
	}

	const active = chat.activeGroupCall?.status === "active";

	if (chat.type === "channel") {
		return { available: false, active: false, reason: null };
	}

	if (chat.members.some((member) => member.isBot === true)) {
		return { available: false, active, reason: "bot" };
	}

	const available = chat.hostedRemotely === true || livekitEnabled;

	return {
		available,
		active,
		reason: available ? null : "livekit",
	};
}
