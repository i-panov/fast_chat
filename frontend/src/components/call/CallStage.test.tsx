import { MantineProvider } from "@mantine/core";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { CallParticipant } from "../../calls/callParticipants.ts";
import { CallStage, filmstripOrder } from "./CallStage.tsx";

vi.mock("./VideoSurface.tsx", () => ({
	VideoSurface: ({ testId, fit }: { testId?: string; fit?: string }) => (
		<div data-testid={testId} data-fit={fit} />
	),
}));

function participant(
	id: string,
	name: string,
	isLocal: boolean,
	extra: Partial<CallParticipant> = {},
): CallParticipant {
	return {
		id,
		name,
		isLocal,
		isSpeaking: false,
		isMicEnabled: true,
		isCameraEnabled: true,
		videoTrack: {} as never,
		...extra,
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

	it("keeps cover on the PiP", () => {
		renderStage([
			participant("me", "Me", true),
			participant("bob", "Bob", false),
		]);

		const pip = screen.getByTestId("call-stage-pip");
		expect(
			within(pip).getByTestId("local-video").getAttribute("data-fit"),
		).toBe("cover");
	});

	it("uses contain for the 3+ full stage and cover for the cards", () => {
		renderStage([
			participant("bob", "Bob", false),
			participant("me", "Me", true),
			participant("carol", "Carol", false),
		]);

		const full = screen.getByTestId("call-stage-full");
		expect(full.querySelector("[data-fit]")?.getAttribute("data-fit")).toBe(
			"contain",
		);
		for (const card of screen.getAllByTestId("call-stage-card")) {
			expect(card.querySelector("[data-fit]")?.getAttribute("data-fit")).toBe(
				"cover",
			);
		}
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

describe("filmstripOrder", () => {
	it("puts participants with a subscribed video first", () => {
		const order = filmstripOrder(
			[
				participant("bob", "Bob", false),
				participant("me", "Me", true),
				participant("carol", "Carol", false),
			],
			["carol"],
		);

		expect(order.map((p) => p.id)).toEqual(["carol", "me", "bob"]);
	});

	it("puts the speaking ones before the silent ones", () => {
		const order = filmstripOrder([
			participant("bob", "Bob", false),
			participant("me", "Me", true),
			participant("carol", "Carol", false, { isSpeaking: true }),
		]);

		expect(order.map((p) => p.id)).toEqual(["carol", "me", "bob"]);
	});

	it("prefers video over speaking and keeps the rest stable", () => {
		const order = filmstripOrder(
			[
				participant("a", "A", false, { isSpeaking: true }),
				participant("b", "B", false),
				participant("c", "C", false),
			],
			["c"],
		);

		expect(order.map((p) => p.id)).toEqual(["c", "a", "b"]);
	});

	it("keeps the incoming order for equal ranks", () => {
		const order = filmstripOrder([
			participant("a", "A", false),
			participant("b", "B", false),
			participant("c", "C", false),
		]);

		expect(order.map((p) => p.id)).toEqual(["a", "b", "c"]);
	});
});
