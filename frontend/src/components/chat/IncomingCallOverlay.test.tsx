import { MantineProvider } from "@mantine/core";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { ChatPageState } from "../../types/chat.ts";
import {
	IncomingCallOverlay,
	IncomingCallSection,
} from "./IncomingCallOverlay.tsx";

function renderOverlay(
	props: Partial<React.ComponentProps<typeof IncomingCallOverlay>> = {},
) {
	return render(
		<MantineProvider>
			<IncomingCallOverlay
				open={true}
				peerNick="bob"
				onAccept={vi.fn()}
				onReject={vi.fn()}
				{...props}
			/>
		</MantineProvider>,
	);
}

describe("IncomingCallOverlay", () => {
	it("takes the call", () => {
		const onAccept = vi.fn();
		renderOverlay({ onAccept });

		fireEvent.click(screen.getByRole("button", { name: "call.accept" }));

		expect(onAccept).toHaveBeenCalledTimes(1);
	});

	it("declines the call", () => {
		const onReject = vi.fn();
		renderOverlay({ onReject });

		fireEvent.click(screen.getByRole("button", { name: "call.reject" }));

		expect(onReject).toHaveBeenCalledTimes(1);
	});

	it("shows nothing when there is no call", () => {
		renderOverlay({ open: false });

		expect(screen.queryByRole("button")).toBeNull();
	});
});

function sectionState(callId: string | null) {
	return {
		call: { phase: callId === null ? "idle" : "incoming", callId },
		acceptCall: vi.fn(),
		rejectCall: vi.fn(),
	} as unknown as ChatPageState;
}

function renderSection(callId: string | null) {
	return render(
		<MantineProvider>
			<IncomingCallSection s={sectionState(callId)} peerNick="bob" />
		</MantineProvider>,
	);
}

describe("IncomingCallSection", () => {
	it("rings the modal for an incoming call", () => {
		renderSection("c1");

		expect(screen.getByRole("button", { name: "call.accept" })).toBeTruthy();
	});

	it("drops the snooze when the call goes away", async () => {
		const view = renderSection("c1");

		expect(screen.getByRole("button", { name: "call.accept" })).toBeTruthy();

		// Escape hides the modal without declining: the banner brings it back.
		fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
		expect(
			await screen.findByRole("button", { name: "call.incomingFrom" }),
		).toBeTruthy();

		// The call ends: the banner goes away with it.
		view.rerender(
			<MantineProvider>
				<IncomingCallSection s={sectionState(null)} peerNick="bob" />
			</MantineProvider>,
		);
		expect(
			screen.queryByRole("button", { name: "call.incomingFrom" }),
		).toBeNull();

		// A new call rings again: the old snooze must not stick to it.
		view.rerender(
			<MantineProvider>
				<IncomingCallSection s={sectionState("c2")} peerNick="bob" />
			</MantineProvider>,
		);
		expect(
			await screen.findByRole("button", { name: "call.accept" }),
		).toBeTruthy();
		expect(
			screen.queryByRole("button", { name: "call.incomingFrom" }),
		).toBeNull();
	});
});
