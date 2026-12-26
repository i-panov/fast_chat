/* eslint-disable max-lines -- the hook test covers joining, keys, rekey races and disconnect cleanup. */
import { act, renderHook, waitFor } from "@testing-library/react";
import { DisconnectReason } from "livekit-client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { GroupCallMediaState } from "../calls/groupCallManager.ts";
import type { GroupCall } from "../types/api.ts";

const joinGroupCall = vi.fn();
const getGroupCallKey = vi.fn();
const putGroupCallKey = vi.fn();
const getMyKeyPair = vi.fn();
const getIdentityKeyPair = vi.fn();
const getRecipientDeviceKeys = vi.fn();
const generateGroupCallKey = vi.fn();
const sealGroupCallKey = vi.fn();
const openGroupCallKey = vi.fn();

vi.mock("@fastchat/shared/api", () => ({
	ApiError: class ApiError extends Error {
		readonly status: number;
		readonly code: string | undefined;

		constructor(status: number, message: string, code?: string) {
			super(message);
			this.status = status;
			this.code = code;
		}
	},
	joinGroupCall,
	getGroupCallKey,
	putGroupCallKey,
}));

vi.mock("@fastchat/shared/e2ee/keys", () => ({
	getMyKeyPair,
	getIdentityKeyPair,
	getRecipientDeviceKeys,
}));

vi.mock("@fastchat/shared/repositories", () => ({
	chatsRepo: {
		getById: vi.fn(() =>
			Promise.resolve({
				members: [{ id: "alice:test" }, { id: "bob:test" }],
			}),
		),
	},
}));

vi.mock("@fastchat/shared/calls/groupCallKeys", async (importOriginal) => {
	const actual =
		await importOriginal<
			typeof import("@fastchat/shared/calls/groupCallKeys")
		>();

	return {
		...actual,
		generateGroupCallKey,
		sealGroupCallKey,
		openGroupCallKey,
	};
});

const mockRoomState = vi.hoisted(() => ({
	phase: "connected",
	disconnectReason: undefined as DisconnectReason | undefined,
}));

const connect = vi.fn(
	(): Promise<GroupCallMediaState> =>
		Promise.resolve({
			micEnabled: true,
			cameraEnabled: true,
			warning: null,
		}),
);
const disconnect = vi.fn(async () => {});
const setKey = vi.fn(async () => {});
const setMicrophoneEnabled = vi.fn(async () => {});
const setCameraEnabled = vi.fn(async () => {});
const managerListeners = new Set<() => void>();
let currentVideoParticipantIds: string[] = [];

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
		getPhase = () => mockRoomState.phase;
		getDisconnectReason = () => mockRoomState.disconnectReason;
		getActiveSpeakerIds = () => [];
		getVideoCap = () => 9;
		getVideoParticipantIds = () => currentVideoParticipantIds;
		isAudioOnly = () => false;
		isE2EEEnabled = () => true;
		isMicrophoneEnabled = () => true;
		isCameraEnabled = () => true;
		isScreenShareEnabled = () => false;
		setScreenShareEnabled = vi.fn(async () => {});
		getCanSwitchCamera = () => false;
		getFacingMode = () => "user" as const;
		switchCamera = vi.fn(async () => {});
		onChange = (listener: () => void) => {
			managerListeners.add(listener);
			return () => {
				managerListeners.delete(listener);
			};
		};
	},
}));

const { ApiError } = await import("@fastchat/shared/api");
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
	managerListeners.clear();
	mockRoomState.phase = "connected";
	mockRoomState.disconnectReason = undefined;
	currentVideoParticipantIds = [];
	getMyKeyPair.mockResolvedValue({
		publicKey: "cHVi",
		privateKey: "cHJp",
	});
	getIdentityKeyPair.mockResolvedValue({
		// biome-ignore lint/security/noSecrets: test fixture, not a credential
		publicKey: "aWRlbnRpdHk=",
		// biome-ignore lint/security/noSecrets: test fixture, not a credential
		privateKey: "cHJpdmF0ZQ==",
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
	getGroupCallKey.mockRejectedValue(new ApiError(404, "not found"));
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

	it("does not leave the current room when another chat asks to join", async () => {
		const { result, rerender } = renderHook(
			({ chatId }: { chatId: string }) => useGroupCall(options({ chatId })),
			{ initialProps: { chatId: "chat-1" } },
		);

		await act(async () => {
			await result.current.join();
		});
		await waitFor(() => expect(result.current.phase).toBe("active"));

		rerender({ chatId: "chat-2" });

		await act(async () => {
			await result.current.join();
		});

		expect(joinGroupCall).toHaveBeenCalledTimes(1);
		expect(disconnect).not.toHaveBeenCalled();
		expect(result.current.call?.chatId).toBe("chat-1");
		expect(result.current.error).toBe("selfBusy");
	});

	it("retries the room once after a transient signaling failure", async () => {
		connect.mockRejectedValueOnce(
			new Error("could not establish signal connection"),
		);
		const { result } = renderHook(() => useGroupCall(options()));

		await act(async () => {
			await result.current.join();
		});

		await waitFor(() => expect(result.current.phase).toBe("active"));
		expect(connect).toHaveBeenCalledTimes(2);
	});

	it("does not retry a browser that cannot enable E2EE", async () => {
		connect.mockRejectedValueOnce(new Error("e2eeUnsupported"));
		const { result } = renderHook(() => useGroupCall(options()));

		await act(async () => {
			await result.current.join();
		});

		await waitFor(() => expect(result.current.phase).toBe("error"));
		expect(result.current.error).toBe("e2eeUnsupported");
		expect(connect).toHaveBeenCalledTimes(1);
	});

	it("refreshes the video tiles when remote participants join", async () => {
		const { result } = renderHook(() => useGroupCall(options()));
		await act(async () => {
			await result.current.join();
		});
		expect(result.current.videoParticipantIds).toEqual([]);

		currentVideoParticipantIds = ["bob:test"];
		act(() => {
			for (const listener of managerListeners) listener();
		});

		expect(result.current.videoParticipantIds).toEqual(["bob:test"]);
	});

	it("maps a direct-call busy refusal to the self-busy code", async () => {
		joinGroupCall.mockRejectedValue(new ApiError(409, "busy", "busy-caller"));

		const { result } = renderHook(() => useGroupCall(options()));
		await act(async () => {
			await result.current.join();
		});

		await waitFor(() => expect(result.current.phase).toBe("error"));
		expect(result.current.error).toBe("selfBusy");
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

describe("useGroupCall disconnect cleanup", () => {
	it("ignores group_call_updated after the call ended", async () => {
		const { result } = renderHook(() => useGroupCall(options()));

		await act(async () => {
			await result.current.join();
		});
		await waitFor(() => expect(result.current.phase).toBe("active"));
		expect(result.current.call?.id).toBe("call-1");
		joinGroupCall.mockClear();
		putGroupCallKey.mockClear();

		mockRoomState.phase = "disconnected";
		mockRoomState.disconnectReason = DisconnectReason.SERVER_SHUTDOWN;
		act(() => {
			for (const listener of managerListeners) listener();
		});

		await waitFor(() => expect(result.current.phase).toBe("ended"));
		expect(result.current.call).toBeNull();

		await act(async () => {
			await result.current.handleCallUpdate(
				call({ participantCount: 5 }),
				"group_call_updated",
			);
		});

		expect(result.current.phase).toBe("ended");
		expect(result.current.call).toBeNull();
		expect(joinGroupCall).not.toHaveBeenCalled();
		expect(putGroupCallKey).not.toHaveBeenCalled();
		expect(disconnect).toHaveBeenCalledTimes(1);

		setKey.mockClear();
		await act(async () => {
			await result.current.handleKeyEvent({
				callId: "call-1",
				version: 4,
				envelopes: [],
			});
		});
		expect(setKey).not.toHaveBeenCalled();
	});

	it("clears the call when another device takes over the identity", async () => {
		const { result } = renderHook(() => useGroupCall(options()));

		await act(async () => {
			await result.current.join();
		});
		await waitFor(() => expect(result.current.phase).toBe("active"));

		mockRoomState.phase = "disconnected";
		mockRoomState.disconnectReason = DisconnectReason.DUPLICATE_IDENTITY;
		act(() => {
			for (const listener of managerListeners) listener();
		});

		await waitFor(() => expect(result.current.phase).toBe("moved"));
		expect(result.current.call).toBeNull();

		await act(async () => {
			await result.current.handleCallUpdate(
				call({ participantCount: 5 }),
				"group_call_updated",
			);
		});

		expect(result.current.phase).toBe("moved");
		expect(result.current.call).toBeNull();
		expect(disconnect).toHaveBeenCalledTimes(1);
	});
});

describe("useGroupCall media fallback", () => {
	it("keeps the call active when the camera permission is denied", async () => {
		connect.mockResolvedValueOnce({
			micEnabled: true,
			cameraEnabled: false,
			warning: "camera",
		});
		const { result } = renderHook(() => useGroupCall(options()));

		await act(async () => {
			await result.current.join();
		});

		expect(result.current.phase).toBe("active");
		expect(result.current.mediaWarning).toBe("camera");
		expect(result.current.cameraEnabled).toBe(false);
	});
});

describe("useGroupCall concurrent rekey race", () => {
	// Hook-level, not e2e: the race needs a live LiveKit SFU (opt-in
	// group-calls suite) and the two-publication simultaneity window is not
	// deterministic without sleep hacks, so both publishers race here instead.
	it("two concurrent publishers yield one winner, the loser adopts without leaving", async () => {
		// Backend-faithful key store: versions are monotonic, the first
		// writer of a version wins and every later one gets the stale
		// conflict. Whatever the interleaving, exactly one publisher wins.
		let stored: { version: number; envelopes: unknown[] } | null = null;
		// Mirror of the latest published envelopes for the winner-key lookup
		// below. Kept as plain `unknown` so narrowing on `stored` cannot leak
		// into the assertion.
		let lastEnvelopes: unknown;
		// Every publisher generates its own distinct key, like production.
		// The envelopes carry the sealed key: opening them yields the
		// publisher's key, exactly as the real openGroupCallKey derives it
		// from the winner's envelopes instead of inventing one.
		const sealedByEnvelopes = new Map<unknown, Uint8Array>();
		generateGroupCallKey.mockImplementation(() =>
			Promise.resolve(crypto.getRandomValues(new Uint8Array(32))),
		);
		sealGroupCallKey.mockImplementation((key: Uint8Array) => {
			const envelopes = [{ keyId: "alice:test" }, { keyId: "bob:test" }];
			sealedByEnvelopes.set(envelopes, key);
			return Promise.resolve(envelopes);
		});
		openGroupCallKey.mockImplementation((envelopes: unknown) =>
			Promise.resolve(sealedByEnvelopes.get(envelopes) ?? null),
		);
		getGroupCallKey.mockImplementation(() => {
			if (stored === null)
				return Promise.reject(new ApiError(404, "not found"));
			return Promise.resolve({
				version: stored.version,
				envelopes: stored.envelopes,
			});
		});
		putGroupCallKey.mockImplementation(
			(
				_token: string,
				_callId: string,
				version: number,
				envelopes: unknown,
			) => {
				if (stored !== null && version <= stored.version) {
					return Promise.reject(
						new ApiError(409, "stale", "group-call-key-stale"),
					);
				}
				stored = { version, envelopes: envelopes as unknown[] };
				lastEnvelopes = envelopes;
				return Promise.resolve({ status: "ok" });
			},
		);
		const deviceA = renderHook(() =>
			useGroupCall(options({ userId: "alice:test" })),
		);
		const deviceB = renderHook(() =>
			useGroupCall(options({ userId: "bob:test" })),
		);

		// Both devices join at once: both read "no key yet" and publish
		// version 1. One wins, the other adopts the winner through the
		// 409 path instead of failing the join.
		await act(async () => {
			await Promise.all([
				deviceA.result.current.join(),
				deviceB.result.current.join(),
			]);
		});
		await waitFor(() => {
			expect(deviceA.result.current.phase).toBe("active");
			expect(deviceB.result.current.phase).toBe("active");
		});

		// Both devices rekey at once on the membership update: both read
		// version 1 and publish version 2. The loser must adopt the winning
		// key, not tear its room down.
		await act(async () => {
			await Promise.all([
				deviceA.result.current.handleCallUpdate(
					call({ rekeyBy: "alice:test" }),
					"group_call_updated",
				),
				deviceB.result.current.handleCallUpdate(
					call({ rekeyBy: "bob:test" }),
					"group_call_updated",
				),
			]);
		});

		await waitFor(() => {
			expect(deviceA.result.current.phase).toBe("active");
			expect(deviceB.result.current.phase).toBe("active");
		});

		// Join race (1, 1) plus rekey race (2, 2): four publications, one
		// stale loser per race. Order-insensitive: the point is exactly one
		// winner per version, whichever device got there first.
		const attempts: number[] = (
			putGroupCallKey.mock.calls as unknown as unknown[][]
		).map((args) => args[2] as number);
		expect([...attempts].sort()).toEqual([1, 1, 2, 2]);

		// Both rooms applied version 2: the winner its own key, the loser
		// the adopted one. Neither device disconnected. Every version-2
		// application must carry the winner's key material: the rooms
		// converge instead of diverging onto different keys.
		const winnerKey = sealedByEnvelopes.get(lastEnvelopes);
		expect(winnerKey).toBeDefined();
		const v2Keys: unknown[] = (setKey.mock.calls as unknown as unknown[][])
			.filter((args) => (args[0] as number) === 2)
			.map((args) => args[1]);
		expect(v2Keys).toHaveLength(2);
		for (const key of v2Keys) {
			expect(key).toEqual(winnerKey);
		}
		expect(disconnect).not.toHaveBeenCalled();
		expect(deviceA.result.current.error).toBeNull();
		expect(deviceB.result.current.error).toBeNull();
	});
});
