import { AccessibilityInfo } from "react-native";
import { describe, expect, it, vi } from "vitest";
import {
	findByTestId,
	pressByTestId,
	renderScreen,
} from "../../../../test/renderScreen.tsx";
import { AttachMenu } from "../ChatComposerMenu.tsx";

describe("AttachMenu", () => {
	it("renders a bottom sheet with accessible attachment items", async () => {
		const onPick = vi.fn();
		const onClose = vi.fn();
		const onPickLocation = vi.fn();
		const motionSpy = vi
			.spyOn(AccessibilityInfo, "isReduceMotionEnabled")
			.mockResolvedValue(true);
		const rendered = await renderScreen(
			<AttachMenu
				visible
				onClose={onClose}
				onPick={onPick}
				onPickLocation={onPickLocation}
			/>,
		);
		try {
			const modal = findByTestId(rendered.container, "attach-menu-modal");
			expect(modal.props.animationType).toBe("none");
			const photo = findByTestId(rendered.container, "attach-menu-item-photo");
			expect(photo.props.accessibilityRole).toBe("button");
			expect(photo.props.accessibilityLabel).toBe("Photo");
			await pressByTestId(rendered.container, "attach-menu-item-photo");
			expect(onPick).toHaveBeenCalledWith("photo");
			await pressByTestId(rendered.container, "attach-menu-item-location");
			expect(onPickLocation).toHaveBeenCalledTimes(1);
			await pressByTestId(rendered.container, "attach-menu-close");
			expect(onClose).toHaveBeenCalledTimes(1);
		} finally {
			motionSpy.mockRestore();
			await rendered.unmount();
		}
	});
});
