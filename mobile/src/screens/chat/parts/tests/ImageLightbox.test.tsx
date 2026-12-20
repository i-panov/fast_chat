import { describe, expect, it, vi } from "vitest";
import {
	findAllByText,
	pressByTestId,
	renderScreen,
} from "../../../../test/renderScreen.tsx";
import { ImageLightbox } from "../ImageLightbox.tsx";

describe("ImageLightbox", () => {
	it("shows the photo counter and closes", async () => {
		const onClose = vi.fn();
		const rendered = await renderScreen(
			<ImageLightbox
				photos={[
					{ id: "a", uri: "file:///a.jpg" },
					{ id: "b", uri: "file:///b.jpg" },
				]}
				startId="b"
				onClose={onClose}
			/>,
		);
		try {
			expect(findAllByText(rendered.container, "2 / 2").length).toBeGreaterThan(
				0,
			);
			await pressByTestId(rendered.container, "lightbox-close");
			expect(onClose).toHaveBeenCalledTimes(1);
		} finally {
			await rendered.unmount();
		}
	});
});
