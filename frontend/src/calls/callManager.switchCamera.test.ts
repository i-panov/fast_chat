import { beforeEach, describe, expect, it, vi } from "vitest";
import { createCallManager } from "./callManager.ts";
import {
	FakePeerConnection,
	fakeApi,
	fakeStream,
	getUserMediaMock,
	stubMedia,
} from "./callTestUtils.ts";

describe("callManager camera switch", () => {
	beforeEach(() => {
		FakePeerConnection.instances = [];
		vi.stubGlobal("RTCPeerConnection", FakePeerConnection);
		stubMedia();
	});

	it("restores the old track when the switch goes stale", async () => {
		const manager = createCallManager(fakeApi());
		await manager.start("chat-1");
		const peer = FakePeerConnection.instances[0];
		const videoSender = peer.senders.find(
			(sender) => (sender.track as { kind: string }).kind === "video",
		);
		if (videoSender === undefined) throw new Error("no video sender");
		const oldTrack = videoSender.track;

		// replaceTrack behaves like the browser: the sender holds the
		// last track it accepted. The call ends while the switch is in
		// flight, so the sender must roll back to the old track while
		// the context stays exactly as the ending left it.
		let cameraOnAfterEnd = true;
		videoSender.replaceTrack = vi.fn((next: unknown): Promise<void> => {
			manager.end();
			cameraOnAfterEnd = manager.state().cameraOn;
			return Promise.resolve().then(() => {
				videoSender.track = next;
			});
		});

		// The camera is off: the rollback below must not report it on.
		manager.toggleCamera();
		expect(manager.state().cameraOn).toBe(false);

		const newStop = vi.fn();
		const replacement = fakeStream(newStop, "back", "environment");
		getUserMediaMock.mockResolvedValueOnce(replacement);
		const newTrack = replacement.videoTrack;

		await manager.switchCamera();

		expect(videoSender.replaceTrack).toHaveBeenCalledWith(newTrack);
		expect(newStop).toHaveBeenCalled();
		expect(videoSender.replaceTrack).toHaveBeenCalledTimes(2);
		expect(videoSender.replaceTrack).toHaveBeenNthCalledWith(2, oldTrack);
		expect(videoSender.track).toBe(oldTrack);
		expect(manager.state().cameraOn).toBe(cameraOnAfterEnd);
	});

	it("leaves the new call alone when the switch goes stale", async () => {
		const manager = createCallManager(fakeApi());
		await manager.start("chat-1");
		const peer = FakePeerConnection.instances[0];
		const videoSender = peer.senders.find(
			(sender) => (sender.track as { kind: string }).kind === "video",
		);
		if (videoSender === undefined) throw new Error("no video sender");
		const oldTrack = videoSender.track;

		// The gate keeps replaceTrack in flight: the old call ends and a
		// new one starts before the stale switch resolves.
		let releaseReplace: () => void = () => {};
		const replaceGate = new Promise<void>((resolve) => {
			releaseReplace = resolve;
		});
		videoSender.replaceTrack = vi.fn(
			(next: unknown): Promise<void> =>
				replaceGate.then(() => {
					videoSender.track = next;
				}),
		);

		// The old call runs with the camera off: a stale branch that
		// writes the context would switch the new call's camera off.
		manager.toggleCamera();

		const newStop = vi.fn();
		getUserMediaMock.mockResolvedValueOnce(
			fakeStream(newStop, "back", "environment"),
		);

		const switching = manager.switchCamera();
		await vi.waitFor(() => {
			expect(videoSender.replaceTrack).toHaveBeenCalled();
		});

		manager.end();
		// The new call captures a fresh stream: without it the harness
		// would reuse the old track object and mask the clobbering.
		getUserMediaMock.mockResolvedValueOnce(fakeStream());
		await manager.start("chat-2");
		releaseReplace();
		await switching;

		// The rollback still happened on the old, closed peer.
		expect(newStop).toHaveBeenCalled();
		expect(videoSender.replaceTrack).toHaveBeenCalledTimes(2);
		expect(videoSender.replaceTrack).toHaveBeenNthCalledWith(2, oldTrack);

		// The new call is up and its camera state is untouched.
		expect(manager.state().phase).toBe("outgoing");
		expect(manager.state().cameraOn).toBe(true);
	});
});
