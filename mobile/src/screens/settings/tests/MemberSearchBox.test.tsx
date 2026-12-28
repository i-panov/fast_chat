import { describe, expect, it, vi } from "vitest";
import { findAllByText, renderScreen } from "../../../test/renderScreen.tsx";
import { MemberSearchBox } from "../MemberSearchBox.tsx";

vi.mock("../../../app/hooks/useUserSearch.ts", () => ({
	useUserSearch: () => ({
		users: [
			{
				id: "human:test",
				nick: "human",
				displayName: "Human",
				isBot: false,
			},
			{ id: "bot:test", nick: "helper", displayName: "Helper", isBot: true },
		],
		status: "idle",
	}),
}));

describe("MemberSearchBox", () => {
	it("filters bots out of group member search when disallowed", async () => {
		const rendered = await renderScreen(
			<MemberSearchBox
				token="tok"
				userId="me:test"
				existingIds={[]}
				busy={false}
				placeholder="Add member"
				allowBots={false}
				onPick={vi.fn()}
			/>,
		);
		try {
			expect(findAllByText(rendered.container, "Human").length).toBeGreaterThan(
				0,
			);
			expect(findAllByText(rendered.container, "Helper").length).toBe(0);
		} finally {
			await rendered.unmount();
		}
	});
});
