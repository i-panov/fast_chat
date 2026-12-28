import { act, useState } from "react";
import { Pressable, Text } from "react-native";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { pressByTestId, renderScreen } from "../../../test/renderScreen.tsx";
import { GroupCallBus } from "./groupCallBus.ts";
import {
	type MobileGroupCall,
	useMobileGroupCall,
} from "./useMobileGroupCall.ts";

const ALICE = "alice:test";

const mocks = vi.hoisted(() => ({
	joinGroupCall: vi.fn(async () => ({
		call: {
			id: "call-1",
			chatId: "chat-1",
			room: "room-1",
			status: "active" as const,
			startedBy: "alice:test",
			startedAt: "2026-12-28T10:00:00Z",
			participantCount: 1,
			peakParticipants: 1,
		},
		livekitUrl: "wss://livekit.test",
		token: "livekit-token",
	})),
	ensureGroupCallKey: vi.fn(async () => ({
		key: new Uint8Array([1, 2, 3]),
		version: 1,
	})),
	connect: vi.fn(async () => ({
		micEnabled: true,
		cameraEnabled: true,
		warning: null,
	})),
	disconnect: vi.fn(async () => undefined),
	listeners: new Set<() => void>(),
}));

vi.mock("@fastchat/shared/api", () => ({
	joinGroupCall: mocks.joinGroupCall,
}));

vi.mock("@fastchat/shared/calls/groupCallKeyExchange", () => ({
	ensureGroupCallKey: mocks.ensureGroupCallKey,
	publishNextGroupCallKey: vi.fn(async () => null),
}));

vi.mock("@fastchat/shared/calls/groupCallKeys", () => ({
	openGroupCallKey: vi.fn(async () => null),
}));

vi.mock("@fastchat/shared/calls/groupCallSession", async (importOriginal) => {
	const actual =
		await importOriginal<
			typeof import("@fastchat/shared/calls/groupCallSession")
		>();
	return {
		...actual,
		accountOwner: vi.fn(async () => null),
	};
});

vi.mock("@fastchat/shared/config/serverConfig", () => ({
	fetchServerConfig: vi.fn(async () => ({ livekitEnabled: true })),
}));

vi.mock("../../../calls/groupCallManager.ts", () => ({
	GroupCallManager: { isSupported: () => true },
}));

const fakeManager = {
	connect: mocks.connect,
	disconnect: mocks.disconnect,
	onChange(listener: () => void) {
		mocks.listeners.add(listener);
		return () => {
			mocks.listeners.delete(listener);
		};
	},
	participants: () => [{ identity: ALICE }],
	isMicrophoneEnabled: () => true,
	isCameraEnabled: () => true,
	isScreenShareEnabled: () => false,
	isE2EEEnabled: () => true,
	isAudioOnly: () => false,
	getActiveSpeakerIds: () => [],
	getVideoCap: () => 9,
	getVideoParticipantIds: () => [],
	getCanSwitchCamera: () => false,
	getFacingMode: () => "user",
	getPhase: () => "connected",
	getDisconnectReason: () => undefined,
	setKey: vi.fn(async () => undefined),
};

let latest: MobileGroupCall | null = null;

function Harness({ bus }: { bus: GroupCallBus }) {
	const [token, setToken] = useState("tok-1");
	const [userId, setUserId] = useState(ALICE);
	const state = useMobileGroupCall({
		token,
		userId,
		bus,
		managerFactory: () => fakeManager as never,
	});
	latest = state;
	return (
		<>
			<Pressable testID="rotate-token" onPress={() => setToken("tok-2")}>
				<Text>Rotate token</Text>
			</Pressable>
			<Pressable testID="switch-account" onPress={() => setUserId("bob:test")}>
				<Text>Switch account</Text>
			</Pressable>
		</>
	);
}

beforeEach(() => {
	vi.clearAllMocks();
	mocks.listeners.clear();
	latest = null;
});

describe("useMobileGroupCall account lifecycle", () => {
	it("keeps the active call across token rotation and tears it down on account switch", async () => {
		const bus = new GroupCallBus();
		const rendered = await renderScreen(<Harness bus={bus} />);
		try {
			await act(async () => {
				await latest?.join("chat-1", [ALICE, "bob:test"], "Team");
			});
			expect(latest?.phase).toBe("active");
			expect(latest?.call?.id).toBe("call-1");
			expect(mocks.connect).toHaveBeenCalledTimes(1);

			await pressByTestId(rendered.container, "rotate-token");
			expect(mocks.disconnect).not.toHaveBeenCalled();
			expect(latest?.phase).toBe("active");
			expect(latest?.call?.id).toBe("call-1");

			await pressByTestId(rendered.container, "switch-account");
			await act(async () => {
				await Promise.resolve();
			});
			expect(mocks.disconnect).toHaveBeenCalledTimes(1);
			expect(latest?.phase).toBe("idle");
			expect(latest?.call).toBeNull();
			expect(latest?.participants).toEqual([]);
		} finally {
			await rendered.unmount();
		}
	});
});
