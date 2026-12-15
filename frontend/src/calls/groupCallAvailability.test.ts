import { describe, expect, it } from "vitest";
import type { Chat } from "../types/api.ts";
import { groupCallAvailability } from "./groupCallAvailability.ts";

function makeChat(overrides: Partial<Chat> = {}): Chat {
	return {
		id: "c1",
		type: "group",
		name: "team",
		ownerId: "alice:local",
		members: [{ id: "alice:local", nick: "Alice" }],
		createdAt: "2026-01-01T00:00:00Z",
		...overrides,
	};
}

describe("groupCallAvailability", () => {
	it("treats a missing chat as unavailable", () => {
		expect(groupCallAvailability(undefined, true)).toEqual({
			available: false,
			active: false,
			reason: null,
		});
	});

	it("requires local LiveKit for a local group", () => {
		expect(groupCallAvailability(makeChat(), false)).toEqual({
			available: false,
			active: false,
			reason: "livekit",
		});
		expect(groupCallAvailability(makeChat(), true)).toEqual({
			available: true,
			active: false,
			reason: null,
		});
	});

	it("allows a federated group without local LiveKit", () => {
		const chat = makeChat({ hostedRemotely: true });
		expect(groupCallAvailability(chat, false)).toEqual({
			available: true,
			active: false,
			reason: null,
		});
	});

	it("rejects a group with a bot", () => {
		const chat = makeChat({
			hostedRemotely: true,
			members: [
				{ id: "alice:local", nick: "Alice" },
				{ id: "bot:local", nick: "Bot", isBot: true },
			],
		});
		expect(groupCallAvailability(chat, true)).toEqual({
			available: false,
			active: false,
			reason: "bot",
		});
	});

	it("forbids group calls in channels", () => {
		const activeCall = {
			id: "gc1",
			chatId: "c1",
			room: "chat:c1",
			status: "active" as const,
			startedBy: "alice:local",
			startedAt: "2026-01-01T00:00:00Z",
			participantCount: 2,
			peakParticipants: 2,
		};
		for (const encryptionMode of ["server", "e2ee"] as const) {
			const chat = makeChat({
				type: "channel",
				encryptionMode,
				activeGroupCall: activeCall,
			});
			expect(groupCallAvailability(chat, true)).toEqual({
				available: false,
				active: false,
				reason: null,
			});
		}
	});

	it("rejects a bot in a local group even when LiveKit is enabled", () => {
		const chat = makeChat({
			members: [
				{ id: "alice:local", nick: "Alice" },
				{ id: "bot:local", nick: "Bot", isBot: true },
			],
		});
		expect(groupCallAvailability(chat, true)).toEqual({
			available: false,
			active: false,
			reason: "bot",
		});
	});

	it("reports an active call and clears it when the call ended", () => {
		const activeCall = {
			id: "gc1",
			chatId: "c1",
			room: "chat:c1",
			status: "active" as const,
			startedBy: "alice:local",
			startedAt: "2026-01-01T00:00:00Z",
			participantCount: 2,
			peakParticipants: 2,
		};
		const activeChat = makeChat({ activeGroupCall: activeCall });
		const endedChat = makeChat({
			activeGroupCall: { ...activeCall, status: "ended" },
		});

		expect(groupCallAvailability(activeChat, true).active).toBe(true);
		expect(groupCallAvailability(endedChat, true).active).toBe(false);
	});
});
