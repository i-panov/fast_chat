import { MantineProvider } from "@mantine/core";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { ChatPageState } from "../../types/chat.ts";
import { CallOverlays } from "./CallSurfaces.tsx";

function directState(overrides: Record<string, unknown> = {}) {
	return {
		user: { id: "me:test", nick: "Me" },
		activeChatId: "chat-1",
		chats: [
			{
				id: "chat-1",
				members: [
					{ id: "me:test", nick: "Me" },
					{ id: "bob:test", nick: "Bob" },
				],
			},
		],
		call: {
			phase: "active",
			chatId: "chat-1",
			peerId: "bob:test",
			peerNick: "Bob",
			muted: false,
			cameraOn: true,
			canSwitchCamera: false,
			facingMode: "user",
			localStream: undefined,
			remoteStream: undefined,
			...overrides,
		},
		groupCall: undefined,
		hangupCall: vi.fn(),
		toggleCallMute: vi.fn(),
		toggleCallCamera: vi.fn(),
		switchCallCamera: vi.fn(),
		selectChat: vi.fn(),
		dismissCall: vi.fn(),
	} as unknown as ChatPageState;
}

function renderOverlays(s: ChatPageState, minimized = false) {
	return render(
		<MantineProvider>
			<CallOverlays
				s={s}
				groupCallsSupported
				isMobile={false}
				groupCallMinimized={false}
				onMinimizeGroupCall={vi.fn()}
				onRestoreGroupCall={vi.fn()}
				onLeaveGroupCall={vi.fn()}
				callMinimized={minimized}
				onMinimizeCall={vi.fn()}
				onRestoreCall={vi.fn()}
			/>
		</MantineProvider>,
	);
}

describe("CallOverlays", () => {
	it("keeps the direct remote audio mounted while the call is minimized", () => {
		const { container } = renderOverlays(directState(), true);

		expect(container.querySelector("audio")).not.toBeNull();
		expect(screen.getAllByText("call.with").length).toBeGreaterThan(0);
	});

	it("shows the ended notice in the chat the call ended in", () => {
		renderOverlays(
			directState({
				phase: "ended",
				reason: "timeout",
				role: "callee",
				chatId: "chat-1",
			}),
		);

		expect(screen.getByText("call.missed")).toBeTruthy();
	});

	it("hides the ended notice in a foreign open chat", () => {
		renderOverlays(
			directState({
				phase: "ended",
				reason: "timeout",
				role: "callee",
				chatId: "chat-9",
			}),
		);

		expect(screen.queryByText("call.missed")).toBeNull();
	});

	it("shows an adopted notice without a chat only with no chat open", () => {
		const s = directState({
			phase: "ended",
			reason: "timeout",
			role: "callee",
			chatId: undefined,
		});
		s.activeChatId = null;
		renderOverlays(s);

		expect(screen.getByText("call.missed")).toBeTruthy();
	});

	it("hides an adopted notice without a chat in a foreign open chat", () => {
		renderOverlays(
			directState({
				phase: "ended",
				reason: "timeout",
				role: "callee",
				chatId: undefined,
			}),
		);

		expect(screen.queryByText("call.missed")).toBeNull();
	});

	it("renders the shared overlay for a group call", () => {
		const s = directState({
			phase: "idle",
		});
		const state = {
			...s,
			groupCall: {
				phase: "active",
				participants: [],
				call: { chatId: "chat-1", participantCount: 2 },
				encrypted: false,
				micEnabled: true,
				cameraEnabled: true,
				mediaWarning: null,
				audioOnly: false,
				canSwitchCamera: false,
				facingMode: "user",
				videoParticipantIds: [],
				setMicEnabled: vi.fn(),
				setCameraEnabled: vi.fn(),
				toggleAudioOnly: vi.fn(),
				switchCamera: vi.fn(),
			},
		} as unknown as ChatPageState;

		renderOverlays(state);

		expect(
			screen.getByRole("dialog", { name: "call.inProgress" }),
		).toBeTruthy();
	});
});
