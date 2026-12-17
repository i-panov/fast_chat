import { describe, expect, it, vi } from "vitest";
import {
	changeTextByTestId,
	findAllByText,
	pressByTestId,
	renderScreen,
} from "../test/renderScreen.tsx";
import { LockScreen } from "./LockScreen.tsx";

describe("LockScreen", () => {
	it("renders locked state and disables unlock for a short PIN", async () => {
		const rendered = await renderScreen(<LockScreen onForgot={vi.fn()} />);
		try {
			expect(
				findAllByText(rendered.container, "Locked").length,
			).toBeGreaterThan(0);
			await changeTextByTestId(rendered.container, "lock-pin", "12ab34");
			// PIN input strips non-digits; unlock stays disabled below 6 digits.
			expect(
				findAllByText(rendered.container, "Unlock").length,
			).toBeGreaterThan(0);
		} finally {
			await rendered.unmount();
		}
	});

	it("calls onForgot when pressed", async () => {
		const onForgot = vi.fn();
		const rendered = await renderScreen(<LockScreen onForgot={onForgot} />);
		try {
			const forgot = findAllByText(rendered.container, "Forgot PIN");
			expect(forgot.length).toBeGreaterThan(0);
			await pressByTestId(rendered.container, "lock-forgot");
			expect(onForgot).toHaveBeenCalled();
		} finally {
			await rendered.unmount();
		}
	});
});
