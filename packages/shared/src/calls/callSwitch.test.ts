import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { configureShared, resetShared } from "../runtime.ts";
import { callAvailability } from "./callAvailability.ts";
import {
	confirmCallSwitchAction,
	OFFLINE_CALL_MESSAGE_KEY,
	requestDirectCallAction,
	requestGroupCallAction,
} from "./callSwitch.ts";

const mocks = vi.hoisted(() => ({
	online: true,
	notify: vi.fn(),
}));

beforeEach(() => {
	mocks.online = true;
	mocks.notify.mockClear();
	resetShared();
	configureShared({
		network: {
			isOnline: () => mocks.online,
			onOnline: () => null,
			onStatusChange: () => null,
		},
		notifications: {
			notify: mocks.notify,
			notifyOfflineHistoryOnce: () => undefined,
		},
	});
});

afterEach(() => {
	resetShared();
});

describe("callAvailability", () => {
	it("reports direct and group calls on other chats as busy", () => {
		expect(
			callAvailability({
				activeChatId: "chat-1",
				call: { phase: "active" },
				groupCall: { phase: "idle" },
			}),
		).toEqual({ directBusy: true, otherCall: "direct" });

		expect(
			callAvailability({
				activeChatId: "chat-1",
				call: { phase: "idle" },
				groupCall: { phase: "active", call: { chatId: "chat-2" } },
			}),
		).toEqual({ directBusy: false, otherCall: "group" });

		expect(
			callAvailability({
				activeChatId: "chat-1",
				call: { phase: "idle" },
				groupCall: { phase: "active", call: { chatId: "chat-1" } },
			}),
		).toEqual({ directBusy: false, otherCall: "none" });
	});

	it("treats the active chat as busy while its group call is joining", () => {
		expect(
			callAvailability({
				activeChatId: "chat-1",
				call: { phase: "idle" },
				groupCall: { phase: "joining" },
			}),
		).toEqual({ directBusy: false, otherCall: "none" });

		expect(
			callAvailability({
				activeChatId: "chat-2",
				call: { phase: "idle" },
				groupCall: { phase: "joining", call: { chatId: "chat-1" } },
			}),
		).toEqual({ directBusy: false, otherCall: "group" });
	});
});

describe("requestDirectCallAction", () => {
	it("starts a direct call when no other call is active", () => {
		const startCall = vi.fn();
		const setSwitchTarget = vi.fn();
		requestDirectCallAction({
			chatId: "chat-1",
			otherCall: "none",
			setSwitchTarget,
			startCall,
		});
		expect(startCall).toHaveBeenCalledWith("chat-1");
		expect(setSwitchTarget).not.toHaveBeenCalled();
	});

	it("asks for confirmation before switching away from another call", () => {
		const startCall = vi.fn();
		const setSwitchTarget = vi.fn();
		requestDirectCallAction({
			chatId: "chat-1",
			otherCall: "group",
			setSwitchTarget,
			startCall,
		});
		expect(startCall).not.toHaveBeenCalled();
		expect(setSwitchTarget).toHaveBeenCalledWith({
			kind: "direct",
			chatId: "chat-1",
		});
	});

	it("refuses to start offline and notifies the user", () => {
		mocks.online = false;
		const startCall = vi.fn();
		const setSwitchTarget = vi.fn();
		requestDirectCallAction({
			chatId: "chat-1",
			otherCall: "none",
			setSwitchTarget,
			startCall,
		});
		expect(startCall).not.toHaveBeenCalled();
		expect(setSwitchTarget).not.toHaveBeenCalled();
		expect(mocks.notify).toHaveBeenCalledWith(OFFLINE_CALL_MESSAGE_KEY);
	});
});

// biome-ignore lint/security/noSecrets: test subject name, not a credential.
describe("requestGroupCallAction", () => {
	it("joins directly when no other call is active", () => {
		const joinGroupCall = vi.fn();
		const setSwitchTarget = vi.fn();
		requestGroupCallAction({
			otherCall: "none",
			activeChatId: "chat-1",
			setSwitchTarget,
			joinGroupCall,
		});
		expect(joinGroupCall).toHaveBeenCalledTimes(1);
		expect(setSwitchTarget).not.toHaveBeenCalled();
	});

	it("asks for confirmation before switching away from a direct call", () => {
		const joinGroupCall = vi.fn();
		const setSwitchTarget = vi.fn();
		requestGroupCallAction({
			otherCall: "direct",
			activeChatId: "chat-1",
			setSwitchTarget,
			joinGroupCall,
		});
		expect(joinGroupCall).not.toHaveBeenCalled();
		expect(setSwitchTarget).toHaveBeenCalledWith({
			kind: "group",
			chatId: "chat-1",
		});
	});
});

describe("confirmCallSwitchAction", () => {
	it("hangs up a direct call before joining a group call", async () => {
		const order: string[] = [];
		const setSwitchTarget = vi.fn();
		const hangupCall = vi.fn(() => {
			order.push("hangup");
			return Promise.resolve();
		});
		const joinGroupCall = vi.fn(() => {
			order.push("join");
			return Promise.resolve();
		});
		await confirmCallSwitchAction({
			target: { kind: "group", chatId: "chat-1" },
			otherCall: "direct",
			setSwitchTarget,
			hangupCall,
			leaveGroupCall: vi.fn(),
			joinGroupCall,
			startCall: vi.fn(),
		});
		expect(setSwitchTarget).toHaveBeenCalledWith(null);
		expect(order).toEqual(["hangup", "join"]);
	});

	it("leaves an active group call before starting a direct call", async () => {
		const order: string[] = [];
		const leaveGroupCall = vi.fn(() => {
			order.push("leave");
			return Promise.resolve();
		});
		const startCall = vi.fn(() => {
			order.push("start");
			return Promise.resolve();
		});
		const hangupCall = vi.fn(() => {
			order.push("hangup");
			return Promise.resolve();
		});
		await confirmCallSwitchAction({
			target: { kind: "direct", chatId: "chat-2" },
			otherCall: "group",
			setSwitchTarget: vi.fn(),
			hangupCall,
			leaveGroupCall,
			joinGroupCall: vi.fn(),
			startCall,
		});
		expect(hangupCall).not.toHaveBeenCalled();
		expect(order).toEqual(["leave", "start"]);
		expect(startCall).toHaveBeenCalledWith("chat-2");
	});

	it("closes the prompt and notifies without switching when offline", async () => {
		mocks.online = false;
		const setSwitchTarget = vi.fn();
		const hangupCall = vi.fn();
		const leaveGroupCall = vi.fn();
		const startCall = vi.fn();
		await confirmCallSwitchAction({
			target: { kind: "direct", chatId: "chat-2" },
			otherCall: "direct",
			setSwitchTarget,
			hangupCall,
			leaveGroupCall,
			joinGroupCall: vi.fn(),
			startCall,
		});
		expect(setSwitchTarget).toHaveBeenCalledWith(null);
		expect(hangupCall).not.toHaveBeenCalled();
		expect(leaveGroupCall).not.toHaveBeenCalled();
		expect(startCall).not.toHaveBeenCalled();
		expect(mocks.notify).toHaveBeenCalledWith(OFFLINE_CALL_MESSAGE_KEY);
	});

	it("does nothing after the user cancels the confirmation", async () => {
		const setSwitchTarget = vi.fn();
		const hangupCall = vi.fn();
		const startCall = vi.fn();
		await confirmCallSwitchAction({
			target: null,
			otherCall: "direct",
			setSwitchTarget,
			hangupCall,
			leaveGroupCall: vi.fn(),
			joinGroupCall: vi.fn(),
			startCall,
		});
		expect(setSwitchTarget).toHaveBeenCalledWith(null);
		expect(hangupCall).not.toHaveBeenCalled();
		expect(startCall).not.toHaveBeenCalled();
	});
});
