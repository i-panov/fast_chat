import { describe, expect, it } from "vitest";
import type { CallContextLike } from "./callContext.ts";
import {
	applyAcceptedCallSignal,
	applyIncomingCallSignal,
	applyIncomingIceSignal,
	dismissEndedCallState,
	handleEndedCallSignal,
	prepareOutgoingCallSignal,
} from "./callSignaling.ts";

function context(overrides: Partial<CallContextLike> = {}): CallContextLike {
	return {
		phase: "idle",
		accepting: false,
		remoteReady: false,
		pendingCandidates: [],
		outgoingCandidates: [],
		muted: false,
		cameraOn: true,
		generation: 0,
		...overrides,
	};
}

describe("callSignaling", () => {
	it("prepares an outgoing call and bumps the generation", () => {
		const ctx = context({ phase: "ended", reason: "hangup", generation: 4 });
		expect(prepareOutgoingCallSignal(ctx, "chat-1")).toBe(5);
		expect(ctx.phase).toBe("outgoing");
		expect(ctx.role).toBe("caller");
		expect(ctx.chatId).toBe("chat-1");
		expect(ctx.reason).toBeUndefined();
	});

	it("accepts an incoming call once and ignores repeated invites", () => {
		const ctx = context();
		const payload = {
			callId: "c-1",
			chatId: "chat-1",
			offer: "offer-sdp",
			from: { id: "bob:test", nick: "bob" },
		};
		expect(applyIncomingCallSignal(ctx, payload)).toBe(payload);
		expect(ctx.phase).toBe("incoming");
		expect(ctx.peerId).toBe("bob:test");
		expect(applyIncomingCallSignal(ctx, payload)).toBeNull();
	});

	it("ignores incoming calls while already busy", () => {
		const ctx = context({ phase: "active", callId: "c-1" });
		expect(
			applyIncomingCallSignal(ctx, {
				callId: "c-2",
				chatId: "chat-1",
				offer: "offer",
				from: { id: "bob:test", nick: "bob" },
			}),
		).toBeNull();
	});

	it("queues ICE candidates before the peer is ready", () => {
		const ctx = context({ phase: "incoming", callId: "c-1" });
		expect(
			applyIncomingIceSignal(ctx, {
				callId: "c-1",
				candidate: { candidate: "c" },
			}),
		).toEqual({ kind: "queued" });
		expect(ctx.pendingCandidates).toHaveLength(1);
	});

	it("rejects ICE candidates of another call", () => {
		const ctx = context({ phase: "incoming", callId: "c-1" });
		expect(
			applyIncomingIceSignal(ctx, {
				callId: "c-2",
				candidate: { candidate: "c" },
			}),
		).toEqual({ kind: "ignored" });
		expect(ctx.pendingCandidates).toHaveLength(0);
	});

	it("closes an incoming call taken by another tab", () => {
		const ctx = context({ phase: "incoming", callId: "c-1" });
		expect(applyAcceptedCallSignal(ctx, { callId: "c-1" })).toEqual({
			kind: "taken-elsewhere",
		});
		expect(ctx.reason).toBe("taken-elsewhere");
	});

	it("deduplicates terminal events and dismisses the ended notice", () => {
		const ctx = context({ phase: "active", callId: "c-1", role: "caller" });
		expect(handleEndedCallSignal(ctx, { callId: "c-1" })).not.toBeNull();
		ctx.lastEndedCallId = "c-1";
		expect(handleEndedCallSignal(ctx, { callId: "c-1" })).toBeNull();
		ctx.phase = "ended";
		expect(dismissEndedCallState(ctx)).toBe(true);
		expect(ctx.phase).toBe("idle");
	});
});
