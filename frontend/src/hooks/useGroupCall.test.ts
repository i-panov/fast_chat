import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { GroupCall } from "../types/api.ts";

const joinGroupCall = vi.fn();
const getGroupCallKey = vi.fn();
const putGroupCallKey = vi.fn();
const getMyKeyPair = vi.fn();
const getRecipientDeviceKeys = vi.fn();
const generateGroupCallKey = vi.fn();
const sealGroupCallKey = vi.fn();
const openGroupCallKey = vi.fn();

vi.mock("../api.ts", () => ({
	joinGroupCall,
	getGroupCallKey,
	putGroupCallKey,
}));

vi.mock("../e2ee/keys.ts", () => ({
	getMyKeyPair,
	getRecipientDeviceKeys,
}));

vi.mock("../calls/groupCallKeys.ts", async (importOriginal) => {
	const actual =
		await importOriginal<typeof import("../calls/groupCallKeys.ts")>();

	return {
		...actual,
		generateGroupCallKey,
		sealGroupCallKey,
		openGroupCallKey,
	};
});

const connect = vi.fn(async () => {});
const disconnect = vi.fn(async () => {});
const setKey = vi.fn(async () => {});
const setMicrophoneEnabled = vi.fn(async () => {});
const setCameraEnabled = vi.fn(async () => {});

vi.mock("../calls/groupCallManager.ts", () => ({
	GroupCallManager: class {
		static isSupported() {
			return true;
		}

		connect = connect;
		disconnect = disconnect;
		setKey = setKey;
		setMicrophoneEnabled = setMicrophoneEnabled;
		setCameraEnabled = setCameraEnabled;
		participants = () => [];
		getPhase = () => "connected";
		isMicrophoneEnabled = () => true;
		isCameraEnabled = () => true;
		onChange = () => () => {};
	},
}));

const { useGroupCall } = await import("./useGroupCall.ts");
const { GroupCallManager } = await import("../calls/groupCallManager.ts");

function call(overrides: Partial<GroupCall> = {}): GroupCall {
	return {
		id: "call-1",
		chatId: "chat-1",
		room: "chat:chat-1",
		status: "active",
		startedBy: "alice:test",
		startedAt: "2026-01-01T00:00:00Z",
		participantCount: 1,
		peakParticipants: 1,
		...overrides,
	};
}

function options(overrides: Record<string, unknown> = {}) {
	return {
		token: "tok",
		chatId: "chat-1",
		userId: "alice:test",
		memberIds: ["alice:test", "bob:test"],
		supported: true,
		managerFactory: () => new GroupCallManager(),
		...overrides,
	};
}

beforeEach(() => {
	vi.clearAllMocks();
	getMyKeyPair.mockResolvedValue({
		publicKey: "cHVi",
		privateKey: "cHJp",
	});
	getRecipientDeviceKeys.mockResolvedValue(
		new Map([
			[
				"alice:test",
				[{ keyId: "alice:test", publicKey: "cHVi", keyVersion: 1 }],
			],
		]),
	);
	generateGroupCallKey.mockResolvedValue(new Uint8Array([1, 2, 3]));
	sealGroupCallKey.mockResolvedValue([{ keyId: "alice:test" }]);
	putGroupCallKey.mockResolvedValue({ status: "ok" });
	getGroupCallKey.mockRejectedValue(new Error("404"));
	joinGroupCall.mockResolvedValue({
		call: call(),
		token: "lk-token",
		livekitUrl: "wss://livekit.example.com",
	});
});

describe("useGroupCall", () => {
	it("joins an existing call and exposes active state", async () => {
		const { result } = renderHook(() => useGroupCall(options()));

		await act(async () => {
			await result.current.join();
		});

		await waitFor(() => expect(result.current.phase).toBe("active"));
		expect(result.current.call?.id).toBe("call-1");
		expect(connect).toHaveBeenCalledWith(
			"wss://livekit.example.com",
			"lk-token",
			expect.any(Uint8Array),
			1,
		);
		expect(putGroupCallKey).toHaveBeenCalled();
	});

	it("maps a full room to the full error", async () => {
		const full = Object.assign(new Error("full"), {
			code: "group-call-full",
		});
		joinGroupCall.mockRejectedValue(full);

		const { result } = renderHook(() => useGroupCall(options()));
		await act(async () => {
			await result.current.join();
		});

		await waitFor(() => expect(result.current.phase).toBe("error"));
		expect(result.current.error).toBe("full");
	});

	it("refuses to start without encoded transforms", async () => {
		const { result } = renderHook(() =>
			useGroupCall(options({ supported: false })),
		);

		await act(async () => {
			await result.current.join();
		});

		expect(result.current.phase).toBe("error");
		expect(result.current.error).toBe("e2eeUnsupported");
		expect(joinGroupCall).not.toHaveBeenCalled();
	});

	it("applies a new key version to the room", async () => {
		openGroupCallKey.mockResolvedValue(new Uint8Array([9]));

		const { result } = renderHook(() => useGroupCall(options()));
		await act(async () => {
			await result.current.join();
		});
		setKey.mockClear();
		await act(async () => {
			await result.current.handleKeyEvent({
				callId: "call-1",
				version: 4,
				envelopes: [{ keyId: "alice:test" }],
			});
		});

		expect(setKey).toHaveBeenCalledWith(4, new Uint8Array([9]));
	});

	it("leaves when its own envelope is missing", async () => {
		openGroupCallKey.mockResolvedValue(null);

		const { result } = renderHook(() => useGroupCall(options()));
		await act(async () => {
			await result.current.join();
		});
		await act(async () => {
			await result.current.handleKeyEvent({
				callId: "call-1",
				version: 4,
				envelopes: [],
			});
		});

		await waitFor(() => expect(result.current.error).toBe("keyUnavailable"));
		expect(result.current.phase).toBe("ended");
	});
});

describe("useGroupCall rekey", () => {
	it("does not rekey on the started event that races the join", async () => {
		const { result } = renderHook(() => useGroupCall(options()));
		await act(async () => {
			await result.current.join();
		});
		putGroupCallKey.mockClear();

		await act(async () => {
			await result.current.handleCallUpdate(
				call({ rekeyBy: "alice:test" }),
				"group_call_started",
			);
		});

		expect(putGroupCallKey).not.toHaveBeenCalled();
	});

	it("adopts the winning version on a stale rekey instead of leaving", async () => {
		const { result } = renderHook(() => useGroupCall(options()));
		await act(async () => {
			await result.current.join();
		});
		setKey.mockClear();
		disconnect.mockClear();

		getGroupCallKey.mockResolvedValue({
			version: 2,
			envelopes: [{ keyId: "alice:test" }],
		});
		openGroupCallKey.mockResolvedValue(new Uint8Array([7]));
		putGroupCallKey.mockRejectedValue({ code: "group-call-key-stale" });

		await act(async () => {
			await result.current.handleCallUpdate(
				call({ rekeyBy: "alice:test" }),
				"group_call_updated",
			);
		});

		expect(setKey).toHaveBeenCalledWith(2, new Uint8Array([7]));
		expect(disconnect).not.toHaveBeenCalled();
		expect(result.current.phase).toBe("active");
	});
});
