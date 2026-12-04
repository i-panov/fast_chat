import { beforeEach, describe, expect, it, vi } from "vitest";
import { createCallManager } from "./callManager.ts";
import {
	FakePeerConnection,
	fakeApi,
	incoming,
	stubMedia,
} from "./callTestUtils.ts";

describe("callManager endings", () => {
	beforeEach(() => {
		FakePeerConnection.instances = [];
		vi.stubGlobal("RTCPeerConnection", FakePeerConnection);
		stubMedia();
	});

	it("ends the call on the server and reports the reason", async () => {
		const api = fakeApi();
		const manager = createCallManager(api);

		await manager.start("chat-1");
		await manager.hangup("peer-left");

		expect(api.hangupCall).toHaveBeenCalledWith("tok", "c-1", "peer-left");
		expect(manager.state().phase).toBe("idle");
	});

	it("keeps the reason of the ending", async () => {
		const manager = createCallManager(fakeApi());

		await manager.start("chat-1");
		manager.handleEnded({ callId: "c-1", reason: "timeout" });

		expect(manager.state().reason).toBe("timeout");
		expect(manager.state().phase).toBe("ended");
	});

	it("keeps the chat of the ending", async () => {
		const manager = createCallManager(fakeApi());

		await manager.start("chat-1");
		manager.handleEnded({
			callId: "c-1",
			chatId: "chat-9",
			reason: "timeout",
		});

		expect(manager.state().chatId).toBe("chat-9");
	});

	it("reports the call that ended while the client was away", () => {
		const manager = createCallManager(fakeApi());

		manager.handleEnded({
			callId: "c-9",
			reason: "timeout",
			peerId: "bob:test",
			role: "callee",
		});

		expect(manager.state().phase).toBe("ended");
		expect(manager.state().reason).toBe("timeout");
		expect(manager.state().peerId).toBe("bob:test");
		expect(manager.state().role).toBe("callee");
	});

	it("remembers which side of the call the user is on", async () => {
		const manager = createCallManager(fakeApi());

		await manager.start("chat-1");

		expect(manager.state().role).toBe("caller");

		manager.end();
		incoming(manager);

		expect(manager.state().role).toBe("callee");
	});

	it("ignores an incoming call while a call is going on", async () => {
		const manager = createCallManager(fakeApi());

		await manager.start("chat-1");
		incoming(manager);

		expect(manager.state().callId).toBe("c-1");
		expect(manager.state().phase).toBe("outgoing");
		expect(manager.state().role).toBe("caller");
	});

	it("closes the notice of the finished call", async () => {
		const manager = createCallManager(fakeApi());

		await manager.start("chat-1");
		manager.handleEnded({ callId: "c-1", reason: "timeout" });

		manager.dismiss();

		expect(manager.state().phase).toBe("idle");
		expect(manager.state().reason).toBeUndefined();
	});

	it("keeps the notice of a call that is going on", async () => {
		const manager = createCallManager(fakeApi());

		await manager.start("chat-1");

		manager.dismiss();

		expect(manager.state().phase).toBe("outgoing");
	});

	it("releases the media when the peer ends the call", async () => {
		const stop = vi.fn();
		stubMedia(stop);

		const manager = createCallManager(fakeApi());

		await manager.start("chat-1");
		manager.handleEnded({ callId: "c-1", reason: "peer-left" });

		expect(stop).toHaveBeenCalled();
		expect(FakePeerConnection.instances[0].closed).toBe(true);
		expect(manager.state().phase).toBe("ended");
	});

	it("ignores the events of another call", async () => {
		const manager = createCallManager(fakeApi());

		await manager.start("chat-1");
		manager.handleEnded({ callId: "other-call", reason: "timeout" });

		expect(manager.state().reason).toBeUndefined();
		expect(manager.state().phase).toBe("outgoing");
	});

	it("keeps the outgoing call when an incoming call arrives", async () => {
		const resolvers: ((value: { callId: string; state: string }) => void)[] =
			[];
		const api = fakeApi({
			startCall: vi.fn(
				() =>
					new Promise<{ callId: string; state: string }>((resolve) => {
						resolvers.push(resolve);
					}),
			),
		});
		const manager = createCallManager(api);

		const first = manager.start("chat-1");

		await vi.waitFor(() => {
			expect(FakePeerConnection.instances.length).toBe(1);
		});

		// An incoming call while the user dials is busy: the outgoing call
		// stays.
		incoming(manager);

		expect(manager.state().phase).toBe("outgoing");

		resolvers[0]({ callId: "c-1", state: "ringing" });
		await first;

		expect(manager.state().callId).toBe("c-1");
		expect(FakePeerConnection.instances[0].closed).toBe(false);
	});

	it("ends the call on the server when the user hangs up while it starts", async () => {
		const stop = vi.fn();
		stubMedia(stop);

		const resolvers: ((value: { callId: string; state: string }) => void)[] =
			[];
		const api = fakeApi({
			startCall: vi.fn(
				() =>
					new Promise<{ callId: string; state: string }>((resolve) => {
						resolvers.push(resolve);
					}),
			),
		});
		const manager = createCallManager(api);

		const started = manager.start("chat-1");

		await vi.waitFor(() => {
			expect(resolvers.length).toBe(1);
		});

		// The user ends the call before the server answered.
		await manager.hangup("hangup");

		expect(manager.state().phase).toBe("idle");
		expect(stop).toHaveBeenCalled();

		resolvers[0]({ callId: "c-1", state: "ringing" });
		await started;

		// The server knows the call now: it must not ring until the window
		// runs out.
		expect(api.hangupCall).toHaveBeenCalledWith("tok", "c-1", "hangup");
	});

	it("does not ask the server for a call that was ended before the request", async () => {
		let giveMedia: () => void = () => {};
		const getUserMedia = vi.fn(
			() =>
				new Promise((resolve) => {
					giveMedia = () =>
						resolve({
							getTracks: () => [{ stop: vi.fn() }],
							getAudioTracks: () => [],
							getVideoTracks: () => [],
						});
				}),
		);

		vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });

		const api = fakeApi();
		const manager = createCallManager(api);

		const started = manager.start("chat-1");

		await vi.waitFor(() => {
			expect(getUserMedia).toHaveBeenCalled();
		});

		// The user ends the call while the camera is being asked for.
		await manager.hangup("hangup");

		giveMedia();
		await started;

		expect(api.startCall).not.toHaveBeenCalled();
		expect(api.hangupCall).not.toHaveBeenCalled();
	});

	it("does nothing when there is no call to end", async () => {
		const api = fakeApi();
		const manager = createCallManager(api);
		const listener = vi.fn();

		manager.subscribe(listener);

		await manager.hangup("hangup");

		expect(api.hangupCall).not.toHaveBeenCalled();
		expect(manager.state().reason).toBeUndefined();
		expect(manager.state().phase).toBe("idle");
		expect(listener).not.toHaveBeenCalled();
	});

	it("does nothing when the call is already over", async () => {
		const api = fakeApi();
		const manager = createCallManager(api);

		await manager.start("chat-1");
		manager.handleEnded({ callId: "c-1", reason: "peer-left" });

		const listener = vi.fn();
		manager.subscribe(listener);

		await manager.hangup("hangup");

		expect(api.hangupCall).not.toHaveBeenCalled();
		expect(manager.state().reason).toBe("peer-left");
		expect(manager.state().phase).toBe("ended");
		expect(listener).not.toHaveBeenCalled();
	});

	it("does not reject a call that is already over", async () => {
		const api = fakeApi();
		const manager = createCallManager(api);

		await manager.start("chat-1");
		manager.handleEnded({ callId: "c-1", reason: "timeout" });

		const listener = vi.fn();
		manager.subscribe(listener);

		await manager.reject();

		expect(api.rejectCall).not.toHaveBeenCalled();
		expect(manager.state().reason).toBe("timeout");
		expect(manager.state().phase).toBe("ended");
		expect(listener).not.toHaveBeenCalled();
	});

	it("ends a ringing call by the local timeout", async () => {
		const stop = vi.fn();
		const stream = stubMedia(stop);
		const api = fakeApi();
		const manager = createCallManager(api);

		await manager.start("chat-1");
		manager.timeout();

		// The terminal event can be lost: the local backstop ends the call,
		// frees the microphone/camera and tells the server.
		expect(api.hangupCall).toHaveBeenCalledWith("tok", "c-1", "timeout");
		expect(manager.state().phase).toBe("ended");
		expect(manager.state().reason).toBe("timeout");
		expect(stream.audioTrack.stop).toHaveBeenCalled();
		expect(stream.videoTrack.stop).toHaveBeenCalled();
	});

	it("ends the call when the answer cannot be applied", async () => {
		const api = fakeApi();
		const manager = createCallManager(api);
		// eslint-disable-next-line @typescript-eslint/unbound-method -- saving the prototype method to restore it after the test
		const original = FakePeerConnection.prototype.setRemoteDescription;

		FakePeerConnection.prototype.setRemoteDescription = () =>
			Promise.reject(new Error("bad answer"));

		try {
			await manager.start("chat-1");
			manager.handleAccepted({ callId: "c-1", answer: "answer-sdp" });

			await vi.waitFor(() => {
				expect(manager.state().phase).toBe("ended");
			});
			expect(api.hangupCall).toHaveBeenCalledWith("tok", "c-1", "peer-left");
		} finally {
			FakePeerConnection.prototype.setRemoteDescription = original;
		}
	});

	it("ignores the repeated ending of the same call", () => {
		const manager = createCallManager(fakeApi());

		manager.handleEnded({
			callId: "c-9",
			reason: "timeout",
			peerId: "bob:test",
			role: "callee",
		});
		const listener = vi.fn();
		manager.subscribe(listener);

		manager.handleEnded({
			callId: "c-9",
			reason: "timeout",
			peerId: "bob:test",
			role: "callee",
		});

		expect(listener).not.toHaveBeenCalled();
	});

	it("ends a failed connection on the server at once", async () => {
		const api = fakeApi();
		const manager = createCallManager(api);

		await manager.start("chat-1");
		FakePeerConnection.instances[0].setConnectionState("failed");

		expect(api.hangupCall).toHaveBeenCalledWith("tok", "c-1", "peer-left");
		expect(manager.state().phase).toBe("ended");
		expect(manager.state().reason).toBe("peer-left");
	});

	it("gives a disconnected connection a grace period", async () => {
		vi.useFakeTimers();
		try {
			const api = fakeApi();
			const manager = createCallManager(api);

			await manager.start("chat-1");
			FakePeerConnection.instances[0].setConnectionState("disconnected");

			// Transient gap: the call stays up and the server hears nothing.
			expect(manager.state().phase).toBe("outgoing");
			expect(api.hangupCall).not.toHaveBeenCalled();

			await vi.advanceTimersByTimeAsync(10_000);

			expect(api.hangupCall).toHaveBeenCalledWith("tok", "c-1", "peer-left");
			expect(manager.state().phase).toBe("ended");
		} finally {
			vi.useRealTimers();
		}
	});

	it("recovers when a disconnected connection heals in time", async () => {
		vi.useFakeTimers();
		try {
			const api = fakeApi();
			const manager = createCallManager(api);

			await manager.start("chat-1");
			const peer = FakePeerConnection.instances[0];
			peer.setConnectionState("disconnected");
			peer.setConnectionState("connected");

			await vi.advanceTimersByTimeAsync(10_000);

			expect(api.hangupCall).not.toHaveBeenCalled();
			expect(manager.state().phase).toBe("outgoing");
		} finally {
			vi.useRealTimers();
		}
	});
});
