import { describe, expect, it } from "vitest";
import { findAllByText, renderScreen } from "../../test/renderScreen.tsx";
import { MobileAvatar } from "./MobileAvatar.tsx";

describe("MobileAvatar", () => {
	it("shows the initial letter when there is no avatar image", async () => {
		const rendered = await renderScreen(<MobileAvatar label="alice" />);
		try {
			expect(findAllByText(rendered.container, "A").length).toBeGreaterThan(0);
		} finally {
			await rendered.unmount();
		}
	});

	it("shows a question mark for an empty label", async () => {
		const rendered = await renderScreen(<MobileAvatar label="" />);
		try {
			expect(findAllByText(rendered.container, "?").length).toBeGreaterThan(0);
		} finally {
			await rendered.unmount();
		}
	});
});
