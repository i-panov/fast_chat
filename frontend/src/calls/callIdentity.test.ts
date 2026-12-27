import {
	signCallAnswer,
	signCallOffer,
	verifyCallAnswerProof,
	verifyCallOfferProof,
} from "@fastchat/shared/calls/callIdentity";
import { ensureIdentityKeys } from "@fastchat/shared/e2ee/identity";
import { setActiveAccountKey } from "@fastchat/shared/storage";
import { describe, expect, it } from "vitest";

const SDP =
	"v=0\r\na=fingerprint:sha-256 AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99\r\n";

describe("call SDP identity signatures", () => {
	it("signs and verifies offers bound to the chat", async () => {
		setActiveAccountKey("alice:localhost:8080");
		await ensureIdentityKeys("alice:localhost:8080");
		setActiveAccountKey("bob:localhost:8080");

		const proof = await signCallOffer("alice:localhost:8080", "chat-1", SDP);
		const incoming = {
			chatId: "chat-1",
			from: { id: "alice:localhost:8080", nick: "alice" },
			offer: SDP,
			fromIdentityKey: proof.identityKey,
			offerSignature: proof.signature,
		};

		await expect(
			verifyCallOfferProof("bob:localhost:8080", incoming),
		).resolves.toBe(true);
		// Tampered fingerprint or another chat must fail.
		await expect(
			verifyCallOfferProof("bob:localhost:8080", {
				...incoming,
				offer: SDP.replace("AA:BB", "AA:BC"),
			}),
		).resolves.toBe(false);
		await expect(
			verifyCallOfferProof("bob:localhost:8080", {
				...incoming,
				chatId: "chat-2",
			}),
		).resolves.toBe(false);
		await expect(
			verifyCallOfferProof("bob:localhost:8080", {
				...incoming,
				offer: "offer-sdp-without-fingerprint",
			}),
		).resolves.toBe(false);
	});

	it("signs and verifies answers bound to the chat", async () => {
		setActiveAccountKey("bob:localhost:8080");
		await ensureIdentityKeys("bob:localhost:8080");
		setActiveAccountKey("alice:localhost:8080");

		const proof = await signCallAnswer("bob:localhost:8080", "chat-1", SDP);
		const accepted = {
			answer: SDP,
			fromId: "bob:localhost:8080",
			fromIdentityKey: proof.identityKey,
			answerSignature: proof.signature,
		};

		await expect(
			verifyCallAnswerProof("alice:localhost:8080", "chat-1", accepted),
		).resolves.toBe(true);
		await expect(
			verifyCallAnswerProof("alice:localhost:8080", "chat-2", accepted),
		).resolves.toBe(false);
	});
});
