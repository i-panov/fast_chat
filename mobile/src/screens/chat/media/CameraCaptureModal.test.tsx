import { beforeEach, describe, expect, it, vi } from "vitest";
import {
	findAllByText,
	pressByTestId,
	renderScreen,
} from "../../../test/renderScreen.tsx";
import { CameraCaptureModal } from "./CameraCaptureModal.tsx";

beforeEach(() => {
	vi.clearAllMocks();
});

describe("CameraCaptureModal", () => {
	it("captures a photo and passes it to onCapture", async () => {
		const onCapture = vi.fn();
		const onClose = vi.fn();
		const rendered = await renderScreen(
			<CameraCaptureModal visible onClose={onClose} onCapture={onCapture} />,
		);
		try {
			expect(
				findAllByText(rendered.container, "Camera").length,
			).toBeGreaterThan(0);
			await pressByTestId(rendered.container, "camera-shutter");
			expect(onCapture).toHaveBeenCalledWith(
				expect.objectContaining({
					uri: "file:///tmp/camera-photo.jpg",
					mimeType: "image/jpeg",
				}),
			);
			expect(onClose).toHaveBeenCalledTimes(1);
		} finally {
			await rendered.unmount();
		}
	});

	it("switches to video mode and records a video", async () => {
		const onCapture = vi.fn();
		const onClose = vi.fn();
		const rendered = await renderScreen(
			<CameraCaptureModal visible onClose={onClose} onCapture={onCapture} />,
		);
		try {
			await pressByTestId(rendered.container, "camera-mode");
			expect(findAllByText(rendered.container, "Photo").length).toBeGreaterThan(
				0,
			);
			await pressByTestId(rendered.container, "camera-shutter");
			expect(onCapture).toHaveBeenCalledWith(
				expect.objectContaining({
					uri: "file:///tmp/camera-video.mp4",
					mimeType: "video/mp4",
				}),
			);
			expect(onClose).toHaveBeenCalledTimes(1);
		} finally {
			await rendered.unmount();
		}
	});

	it("flips the camera when the switch button is pressed", async () => {
		const rendered = await renderScreen(
			<CameraCaptureModal visible onClose={vi.fn()} onCapture={vi.fn()} />,
		);
		try {
			await pressByTestId(rendered.container, "camera-flip");
			expect(
				findAllByText(rendered.container, "Switch camera").length,
			).toBeGreaterThan(0);
		} finally {
			await rendered.unmount();
		}
	});
});
