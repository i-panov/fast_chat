import { act } from "react";
import { describe, expect, it, vi } from "vitest";
import {
	findAllByText,
	findByTestId,
	pressByTestId,
	renderScreen,
} from "../../../../test/renderScreen.tsx";
import { ImageLightbox } from "../image/ImageLightbox.tsx";
import { ZoomablePhoto } from "../image/ZoomablePhoto.tsx";

function touchEvent(
	first: [number, number],
	second?: [number, number],
): unknown {
	const touches = [{ pageX: first[0], pageY: first[1] }];
	if (second !== undefined) {
		touches.push({ pageX: second[0], pageY: second[1] });
	}
	return { nativeEvent: { touches } };
}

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

	it("pinch-zooms the current photo and returns to 1x", async () => {
		const rendered = await renderScreen(
			<ZoomablePhoto
				id="a"
				uri="file:///a.jpg"
				canSwipePrev={false}
				canSwipeNext
				onNavigate={vi.fn()}
			/>,
		);
		try {
			const stage = findByTestId(rendered.container, "lightbox-photo-a");
			const grant = stage.props.onResponderGrant as (event: unknown) => void;
			const move = stage.props.onResponderMove as (event: unknown) => void;
			await act(async () => {
				grant(touchEvent([100, 300], [200, 300]));
				move(touchEvent([50, 300], [250, 300]));
			});
			const image = findByTestId(rendered.container, "lightbox-photo-image-a");
			const style = image.props.style as Array<{
				transform?: Array<{ scale?: number }>;
			}>;
			const scale = style
				.flatMap((entry) => entry.transform ?? [])
				.find((entry) => entry.scale !== undefined)?.scale;
			expect(scale).toBeGreaterThan(1.5);

			await act(async () => {
				move(touchEvent([150, 300], [150, 300]));
			});
			const resetImage = findByTestId(
				rendered.container,
				"lightbox-photo-image-a",
			);
			const resetStyle = resetImage.props.style as Array<{
				transform?: Array<{ scale?: number }>;
			}>;
			const resetScale = resetStyle
				.flatMap((entry) => entry.transform ?? [])
				.find((entry) => entry.scale !== undefined)?.scale;
			expect(resetScale).toBe(1);
		} finally {
			await rendered.unmount();
		}
	});

	it("swipes to the next photo at 1x", async () => {
		const rendered = await renderScreen(
			<ImageLightbox
				photos={[
					{ id: "a", uri: "file:///a.jpg" },
					{ id: "b", uri: "file:///b.jpg" },
				]}
				startId="a"
				onClose={vi.fn()}
			/>,
		);
		try {
			const stage = findByTestId(rendered.container, "lightbox-photo-a");
			const grant = stage.props.onResponderGrant as (event: unknown) => void;
			const move = stage.props.onResponderMove as (event: unknown) => void;
			const release = stage.props.onResponderRelease as (
				event: unknown,
			) => void;
			await act(async () => {
				grant(touchEvent([300, 300]));
				move(touchEvent([150, 300]));
				release(touchEvent([150, 300]));
			});
			expect(findAllByText(rendered.container, "2 / 2").length).toBeGreaterThan(
				0,
			);
		} finally {
			await rendered.unmount();
		}
	});
});
