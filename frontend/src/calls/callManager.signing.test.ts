import type { CallSigner } from "@fastchat/shared/calls/callIdentity";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createCallManager } from "./callManager.ts";
import { FakePeerConnection, fakeApi, stubMedia } from "./callTestUtils.ts";

const PROOF = { identityKey: "peer-key", signature: "peer-signature" };

function fakeSigner(overrides: Partial<CallSigner> = {}) {
	const signOffer = vi.fn(() => Promise.resolve(PROOF));
	const signAnswer = vi.fn(() => Promise.resolve(PROOF));
	const verifyOffer = vi.fn(() => Promise.resolve(true));
	const verifyAnswer = vi.fn(() => Promise.resolve(true));
	const signer: CallSigner = {
		signOffer,
		signAnswer,
		verifyOffer,
		verifyAnswer,
		...overrides,
	};
	return { signer, signOffer, signAnswer, verifyOffer, verifyAnswer };
}

describe("callManager SDP signatures", () => {
	beforeEach(() => {
		FakePeerConnection.instances = [];
		vi.stubGlobal("RTCPeerConnection", FakePeerConnection);
		stubMedia();
	});

	it("signs the offer before starting and relays the proof", async () => {
		const api = fakeApi();
		const { signer, signOffer } = fakeSigner();
		const manager = createCallManager(api, [], signer);

		await manager.start("chat-1");

		expect(signOffer).toHaveBeenCalledWith("chat-1", "offer-sdp");
		expect(api.startCall).toHaveBeenCalledWith(
			"tok",
			"chat-1",
			"offer-sdp",
			PROOF,
		);
	});

	it("rejects an incoming offer with an invalid signature before accepting it", async () => {
		const api = fakeApi();
		const verifyOffer = vi.fn(() => Promise.resolve(false));
		const { signer } = fakeSigner({ verifyOffer });
		const manager = createCallManager(api, [], signer);

		manager.handleIncoming({
			callId: "c-2",
			chatId: "chat-2",
			offer: "offer-sdp",
			from: { id: "bob:test", nick: "bob" },
			fromIdentityKey: PROOF.identityKey,
			offerSignature: PROOF.signature,
		});

		await expect(manager.accept()).rejects.toThrow(
			"invalid call offer signature",
		);
		expect(FakePeerConnection.instances).toHaveLength(0);
		expect(api.rejectCall).toHaveBeenCalledWith("tok", "c-2");
		expect(manager.state().phase).toBe("idle");
	});

	it("verifies the offer and signs the answer", async () => {
		const api = fakeApi();
		const { signer, signAnswer, verifyOffer } = fakeSigner();
		const manager = createCallManager(api, [], signer);

		manager.handleIncoming({
			callId: "c-2",
			chatId: "chat-2",
			offer: "offer-sdp",
			from: { id: "bob:test", nick: "bob" },
			fromIdentityKey: PROOF.identityKey,
			offerSignature: PROOF.signature,
		});
		await manager.accept();

		expect(verifyOffer).toHaveBeenCalledWith(
			expect.objectContaining({
				chatId: "chat-2",
				offer: "offer-sdp",
				fromIdentityKey: PROOF.identityKey,
				offerSignature: PROOF.signature,
			}),
		);
		expect(signAnswer).toHaveBeenCalledWith("chat-2", "answer-sdp");
		expect(api.acceptCall).toHaveBeenCalledWith(
			"tok",
			"c-2",
			"answer-sdp",
			PROOF,
		);
	});

	it("verifies the answer before applying it to the peer", async () => {
		const api = fakeApi();
		const verifyAnswer = vi.fn(() => Promise.resolve(false));
		const { signer } = fakeSigner({ verifyAnswer });
		const manager = createCallManager(api, [], signer);

		await manager.start("chat-1");
		manager.handleAccepted({
			callId: "c-1",
			answer: "answer-sdp",
			fromId: "bob:test",
			fromIdentityKey: PROOF.identityKey,
			answerSignature: PROOF.signature,
		});

		await vi.waitFor(() => {
			expect(manager.state().phase).toBe("ended");
		});
		expect(FakePeerConnection.instances[0].remoteDescription).toBeNull();
		expect(verifyAnswer).toHaveBeenCalledWith(
			"chat-1",
			expect.objectContaining({
				answer: "answer-sdp",
				fromId: "bob:test",
				fromIdentityKey: PROOF.identityKey,
				answerSignature: PROOF.signature,
			}),
		);
	});
});
