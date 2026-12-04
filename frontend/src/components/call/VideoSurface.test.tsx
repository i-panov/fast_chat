import { render, screen } from "@testing-library/react";
import type { Track } from "livekit-client";
import { createRef } from "react";
import { describe, expect, it, vi } from "vitest";
import { VideoSurface } from "./VideoSurface.tsx";

describe("VideoSurface", () => {
	it("attaches a media stream to the video element", () => {
		const stream = { id: "local" } as unknown as MediaStream;
		render(<VideoSurface stream={stream} label="call.localVideo" />);

		const video = screen.getByLabelText<HTMLVideoElement>("call.localVideo");
		expect(video.srcObject).toBe(stream);
	});

	it("attaches and detaches a LiveKit track", () => {
		const attach = vi.fn();
		const detach = vi.fn();
		const track = { attach, detach } as unknown as Track;

		const { unmount } = render(
			<VideoSurface track={track} label="call.remoteVideo" />,
		);

		const video = screen.getByLabelText("call.remoteVideo");
		expect(attach).toHaveBeenCalledWith(video);

		unmount();
		expect(detach).toHaveBeenCalledWith(video);
	});

	it("forwards the test id and encryption marker", () => {
		render(
			<VideoSurface label="call.remoteVideo" testId="remote-video" encrypted />,
		);

		const video = screen.getByTestId("remote-video");
		expect(video.getAttribute("data-encrypted")).toBe("true");
	});

	it("is muted for the local preview", () => {
		render(<VideoSurface label="call.localVideo" muted />);

		expect(
			screen.getByLabelText<HTMLVideoElement>("call.localVideo").muted,
		).toBe(true);
	});

	it("exposes the media element ref", () => {
		const ref = createRef<HTMLVideoElement>();
		render(<VideoSurface ref={ref} label="call.remoteVideo" />);

		expect(ref.current).toBeInstanceOf(HTMLVideoElement);
	});
});
