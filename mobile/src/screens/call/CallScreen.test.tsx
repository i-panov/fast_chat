import { beforeEach, describe, expect, it, vi } from "vitest";
import type { MobileCall } from "../../app/hooks/call/useMobileCall.ts";
import {
	findAllByText,
	pressByTestId,
	renderScreen,
} from "../../test/renderScreen.tsx";
import { CallScreen } from "./CallScreen.tsx";

function makeCall(overrides: Partial<MobileCall["state"]> = {}): MobileCall {
	const state: MobileCall["state"] = {
		phase: "incoming",
		role: "callee",
		callId: "call-1",
		chatId: "chat-1",
		peerId: "bob:test",
		peerNick: "bob",
		muted: false,
		cameraOn: true,
		...overrides,
	};
	return {
		manager: null,
		state,
		start: vi.fn(async () => undefined),
		accept: vi.fn(async () => undefined),
		reject: vi.fn(async () => undefined),
		hangup: vi.fn(async () => undefined),
		toggleMute: vi.fn(),
		toggleCamera: vi.fn(),
		switchCamera: vi.fn(),
		dismiss: vi.fn(),
		handleAction: vi.fn(async () => undefined),
	};
}

beforeEach(() => {
	vi.clearAllMocks();
});

describe("CallScreen", () => {
	it("shows an incoming call with accept and reject", async () => {
		const call = makeCall();
		const rendered = await renderScreen(
			<CallScreen call={call} peerName="bob" />,
		);
		try {
			expect(
				findAllByText(rendered.container, "Incoming call from bob").length,
			).toBeGreaterThan(0);
			await pressByTestId(rendered.container, "call-accept");
			expect(call.accept).toHaveBeenCalledTimes(1);
			await pressByTestId(rendered.container, "call-reject");
			expect(call.reject).toHaveBeenCalledTimes(1);
		} finally {
			await rendered.unmount();
		}
	});

	it("shows an outgoing call and lets the caller cancel", async () => {
		const call = makeCall({ phase: "outgoing", role: "caller" });
		const rendered = await renderScreen(
			<CallScreen call={call} peerName="bob" />,
		);
		try {
			expect(
				findAllByText(rendered.container, "Call with bob").length,
			).toBeGreaterThan(0);
			await pressByTestId(rendered.container, "call-hangup");
			expect(call.hangup).toHaveBeenCalledTimes(1);
		} finally {
			await rendered.unmount();
		}
	});

	it("shows active call controls and toggles mute and camera", async () => {
		const call = makeCall({
			phase: "active",
			role: "caller",
			canSwitchCamera: true,
		});
		const rendered = await renderScreen(
			<CallScreen call={call} peerName="bob" />,
		);
		try {
			expect(findAllByText(rendered.container, "bob").length).toBeGreaterThan(
				0,
			);
			await pressByTestId(rendered.container, "call-mute");
			expect(call.toggleMute).toHaveBeenCalledTimes(1);
			await pressByTestId(rendered.container, "call-camera");
			expect(call.toggleCamera).toHaveBeenCalledTimes(1);
			await pressByTestId(rendered.container, "call-switch-camera");
			expect(call.switchCamera).toHaveBeenCalledTimes(1);
			await pressByTestId(rendered.container, "call-hangup");
			expect(call.hangup).toHaveBeenCalledTimes(1);
		} finally {
			await rendered.unmount();
		}
	});

	it("reports a declined outgoing call and dismisses it", async () => {
		const call = makeCall({
			phase: "ended",
			role: "caller",
			reason: "rejected",
		});
		const rendered = await renderScreen(
			<CallScreen call={call} peerName="bob" />,
		);
		try {
			expect(
				findAllByText(rendered.container, "The call was declined").length,
			).toBeGreaterThan(0);
			await pressByTestId(rendered.container, "call-dismiss");
			expect(call.dismiss).toHaveBeenCalledTimes(1);
		} finally {
			await rendered.unmount();
		}
	});
});
