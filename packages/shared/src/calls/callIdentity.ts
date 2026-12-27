import { signSenderBinding, verifySenderBinding } from "../e2ee/crypto.ts";
import { ensureIdentityKeys, getIdentityKeyPair } from "../e2ee/identity.ts";
import { pinSenderIdentity } from "../e2ee/identityTrust.ts";
import { getAccountScope } from "../e2ee/keyLocks.ts";
import type {
	CallAcceptedPayload,
	CallIncomingPayload,
	CallProof,
} from "../types/api.ts";

const OFFER_AAD_PREFIX = "call-offer:";
const ANSWER_AAD_PREFIX = "call-answer:";
const SDP_FINGERPRINT_RE = /^a=fingerprint:\S+ [0-9A-Fa-f:]{20,}\r?$/m;

// callOfferAad and callAnswerAad bind a signature to the chat: a signed SDP
// captured in one chat cannot be replayed into another.
export function callOfferAad(chatId: string): string {
	return `${OFFER_AAD_PREFIX}${chatId}`;
}

export function callAnswerAad(chatId: string): string {
	return `${ANSWER_AAD_PREFIX}${chatId}`;
}

// sdpHasFingerprint rejects a payload that carries no DTLS fingerprint line:
// the signature alone proves who authored the bytes, not that the bytes are
// a usable WebRTC description.
export function sdpHasFingerprint(sdp: string): boolean {
	return SDP_FINGERPRINT_RE.test(sdp);
}

async function currentIdentity(scope: string) {
	if (scope === "") throw new Error("call signing requires an active account");
	const identity = await getIdentityKeyPair(scope);
	if (identity !== null) return identity;
	return ensureIdentityKeys(scope);
}

export async function signCallOffer(
	scope: string,
	chatId: string,
	offer: string,
): Promise<CallProof> {
	const identity = await currentIdentity(scope);
	const signature = await signSenderBinding(
		identity,
		callOfferAad(chatId),
		offer,
	);
	return { identityKey: identity.publicKey, signature };
}

export async function signCallAnswer(
	scope: string,
	chatId: string,
	answer: string,
): Promise<CallProof> {
	const identity = await currentIdentity(scope);
	const signature = await signSenderBinding(
		identity,
		callAnswerAad(chatId),
		answer,
	);
	return { identityKey: identity.publicKey, signature };
}

export async function verifyCallOfferProof(
	scope: string,
	payload: Pick<
		CallIncomingPayload,
		"chatId" | "from" | "offer" | "fromIdentityKey" | "offerSignature"
	>,
): Promise<boolean> {
	if (
		payload.fromIdentityKey === undefined ||
		payload.offerSignature === undefined ||
		!sdpHasFingerprint(payload.offer)
	) {
		return false;
	}
	const valid = await verifySenderBinding(
		payload.fromIdentityKey,
		callOfferAad(payload.chatId),
		payload.offer,
		payload.offerSignature,
	);
	if (!valid) return false;
	try {
		await pinSenderIdentity(payload.from.id, payload.fromIdentityKey, scope);
	} catch {
		return false;
	}
	return true;
}

export async function verifyCallAnswerProof(
	scope: string,
	chatId: string,
	payload: Pick<
		CallAcceptedPayload,
		"answer" | "fromId" | "fromIdentityKey" | "answerSignature"
	>,
): Promise<boolean> {
	if (
		payload.answer === undefined ||
		payload.fromId === undefined ||
		payload.fromIdentityKey === undefined ||
		payload.answerSignature === undefined ||
		!sdpHasFingerprint(payload.answer)
	) {
		return false;
	}
	const valid = await verifySenderBinding(
		payload.fromIdentityKey,
		callAnswerAad(chatId),
		payload.answer,
		payload.answerSignature,
	);
	if (!valid) return false;
	try {
		await pinSenderIdentity(payload.fromId, payload.fromIdentityKey, scope);
	} catch {
		return false;
	}
	return true;
}

export interface CallSigner {
	signOffer(chatId: string, offer: string): Promise<CallProof>;
	signAnswer(chatId: string, answer: string): Promise<CallProof>;
	verifyOffer(
		payload: Pick<
			CallIncomingPayload,
			"chatId" | "from" | "offer" | "fromIdentityKey" | "offerSignature"
		>,
	): Promise<boolean>;
	verifyAnswer(
		chatId: string,
		payload: Pick<
			CallAcceptedPayload,
			"answer" | "fromId" | "fromIdentityKey" | "answerSignature"
		>,
	): Promise<boolean>;
}

// createCallIdentitySigner builds the production signer bound to the active
// account. The app injects it into the call manager so offers and answers
// are signed and verified on both ends.
export function createCallIdentitySigner(
	scope: () => string = getAccountScope,
): CallSigner {
	return {
		signOffer: (chatId, offer) => signCallOffer(scope(), chatId, offer),
		signAnswer: (chatId, answer) => signCallAnswer(scope(), chatId, answer),
		verifyOffer: (payload) => verifyCallOfferProof(scope(), payload),
		verifyAnswer: (chatId, payload) =>
			verifyCallAnswerProof(scope(), chatId, payload),
	};
}
