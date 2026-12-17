import { describe, expect, it } from "vitest";
import {
	findAllByText,
	pressByTestId,
	renderScreen,
} from "../../test/renderScreen.tsx";
import { NotificationsCard } from "./NotificationsCard.tsx";

describe("NotificationsCard", () => {
	it("renders diagnostics rows and actions", async () => {
		const rendered = await renderScreen(<NotificationsCard />);
		try {
			expect(
				findAllByText(rendered.container, "Notifications").length,
			).toBeGreaterThan(0);
			expect(
				findAllByText(rendered.container, "Allow notifications").length,
			).toBeGreaterThan(0);
		} finally {
			await rendered.unmount();
		}
	});

	it("refresh button is pressable without throwing", async () => {
		const rendered = await renderScreen(<NotificationsCard />);
		try {
			await pressByTestId(rendered.container, "notifications-refresh");
			expect(
				findAllByText(rendered.container, "Refresh").length,
			).toBeGreaterThan(0);
		} finally {
			await rendered.unmount();
		}
	});
});
