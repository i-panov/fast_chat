import { MantineProvider } from "@mantine/core";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { CallParticipant } from "../../calls/callParticipants.ts";
import { CallStage } from "./CallStage.tsx";

vi.mock("./VideoSurface.tsx", () => ({
	VideoSurface: ({ testId }: { testId?: string }) => (
		<div data-testid={testId} />
	),
}));

function participant(
	id: string,
	name: string,
	isLocal: boolean,
): CallParticipant {
	return {
		id,
		name,
		isLocal,
		isSpeaking: false,
		isMicEnabled: true,
		isCameraEnabled: true,
		videoTrack: {} as never,
	};
}

function renderStage(
	participants: CallParticipant[],
	overrides: Partial<React.ComponentProps<typeof CallStage>> = {},
) {
	return render(
		<MantineProvider>
			<CallStage
				participants={participants}
				audioOnly={false}
				localFront
				{...overrides}
			/>
		</MantineProvider>,
	);
}

describe("CallStage", () => {
	it("shows one participant full-screen", () => {
		renderStage([participant("me", "Me", true)]);

		const full = screen.getByTestId("call-stage-full");
		expect(within(full).getByTestId("local-video")).toBeTruthy();
		expect(screen.queryByTestId("call-stage-pip")).toBeNull();
	});

	it("puts the local preview in a PiP and swaps on tap", () => {
		renderStage([
			participant("me", "Me", true),
			participant("bob", "Bob", false),
		]);

		let full = screen.getByTestId("call-stage-full");
		let pip = screen.getByTestId("call-stage-pip");
		expect(within(full).getByTestId("remote-video")).toBeTruthy();
		expect(within(pip).getByTestId("local-video")).toBeTruthy();

		fireEvent.click(pip);

		full = screen.getByTestId("call-stage-full");
		pip = screen.getByTestId("call-stage-pip");
		expect(within(full).getByTestId("local-video")).toBeTruthy();
		expect(within(pip).getByTestId("remote-video")).toBeTruthy();
	});

	it("hands the screen to the peer when a solo call becomes a two-person one", () => {
		const me = participant("me", "Me", true);
		const bob = participant("bob", "Bob", false);
		const { rerender } = renderStage([me]);

		expect(
			within(screen.getByTestId("call-stage-full")).getByTestId("local-video"),
		).toBeTruthy();

		rerender(
			<MantineProvider>
				<CallStage participants={[me, bob]} audioOnly={false} localFront />
			</MantineProvider>,
		);

		const full = screen.getByTestId("call-stage-full");
		const pip = screen.getByTestId("call-stage-pip");
		expect(within(full).getByTestId("remote-video")).toBeTruthy();
		expect(within(pip).getByTestId("local-video")).toBeTruthy();
	});

	it("uses a local-first filmstrip for three or more participants", () => {
		renderStage([
			participant("bob", "Bob", false),
			participant("me", "Me", true),
			participant("carol", "Carol", false),
		]);

		const cards = screen.getAllByTestId("call-stage-card");
		expect(cards).toHaveLength(3);
		expect(within(cards[0]).getByText("Me")).toBeTruthy();
		expect(cards[0].getAttribute("aria-pressed")).toBe("false");

		fireEvent.click(cards[2]);

		expect(cards[2].getAttribute("aria-pressed")).toBe("true");
	});

	it("renders avatars in audio-only mode", () => {
		renderStage(
			[participant("me", "Me", true), participant("bob", "Bob", false)],
			{ audioOnly: true },
		);

		expect(screen.queryByTestId("remote-video")).toBeNull();
		expect(screen.queryByTestId("local-video")).toBeNull();
	});
});
