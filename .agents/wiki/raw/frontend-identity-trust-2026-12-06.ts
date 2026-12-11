import { metaRepo } from "../db/metaRepo.ts";
import { notify } from "../db/notify.ts";
import type { IdentityChangeInfo } from "../types/api.ts";
import { samePublicKey, verifySenderBinding } from "./crypto.ts";
import {
	getAccountScope,
	getIdentityHistory,
	getIdentityKeyPair,
	KEY_TAB_ID,
	withAccountKeyLock,
} from "./keys.ts";

const identityPin = (userId: string) => `e2ee.identity.${userId}`;
const identityTrust = (userId: string) => `e2ee.identityTrust.${userId}`;

const IDENTITY_TRUST_EVENT = "e2ee:identity-trusted";
const IDENTITY_TRUST_CHANNEL = "fastchat-identity-trust";

interface IdentityTrustSignal {
	scope: string;
	fromId: string;
	tabId: string;
}

type PeerIdentityDecision = "trusted" | "changed" | { trustedKeys: string[] };

// SenderIdentityChangedError is raised only after the message content already
// decrypted: the identity signature is valid, but it does not match the
// identity this account pinned for the sender. Contacts must confirm the new
// key explicitly, otherwise a server could silently substitute its own.
export class SenderIdentityChangedError extends Error {
	readonly change: IdentityChangeInfo;

	constructor(change: IdentityChangeInfo) {
		super(
			change.own ? "own sender identity changed" : "sender identity changed",
		);
		this.name = "SenderIdentityChangedError";
		this.change = change;
	}
}

function stringKeys(value: unknown): string[] {
	return Array.isArray(value)
		? value.filter((item): item is string => typeof item === "string")
		: [];
}

function uniqueKeys(keys: string[]): string[] {
	const out: string[] = [];
	for (const key of keys) {
		if (key === "") continue;
		if (out.some((known) => samePublicKey(known, key))) continue;
		out.push(key);
	}
	return out;
}

async function evaluatePeerIdentity(
	pinned: string,
	trusted: string[],
	identityKey: string,
	chain?: Array<{ from: string; to: string; signature: string }>,
): Promise<PeerIdentityDecision> {
	if (pinned === "") {
		return { trustedKeys: uniqueKeys([...trusted, identityKey]) };
	}
	if (samePublicKey(pinned, identityKey)) return "trusted";
	if (trusted.some((key) => samePublicKey(key, identityKey))) return "trusted";
	// Walk the sender-provided rotation chain from the pinned identity. Only
	// cryptographically verified hops become trusted; unrelated links in the
	// same (attacker-controlled) array are ignored.
	let current = pinned;
	const verified = [pinned];
	for (const link of chain ?? []) {
		if (!samePublicKey(link.from, current)) continue;
		const valid = await verifySenderBinding(
			current,
			`identity-rotation:${current}`,
			link.to,
			link.signature,
		);
		if (!valid) throw new Error("invalid identity rotation");
		current = link.to;
		verified.push(current);
		if (samePublicKey(current, identityKey)) {
			return {
				trustedKeys: uniqueKeys([...trusted, ...verified, identityKey]),
			};
		}
	}
	return "changed";
}

// pinSenderIdentity pins the account identity of a sender on first use. A
// signed rotation chain is accepted automatically; an unsigned replacement is
// reported to the caller so the UI can ask the user.
export async function pinSenderIdentity(
	fromId: string,
	identityKey: string,
	viewerId: string,
	chain?: Array<{ from: string; to: string; signature: string }>,
): Promise<void> {
	// The account database is keyed by the viewer's user id. Resolving the
	// active account here would race a switch in the middle of decryption and
	// could write the pin into another account's store.
	const scope = viewerId === "" ? getAccountScope() : viewerId;
	// Own messages must still carry our identity (current or historical):
	// otherwise the server could forge a message "from me" with its own key.
	if (fromId === viewerId) {
		const own = await getIdentityKeyPair(scope);
		if (own !== null && samePublicKey(own.publicKey, identityKey)) return;
		const history = await getIdentityHistory(scope);
		if (history.some((key) => samePublicKey(key, identityKey))) return;
		// Another device of this account may have rotated the signing key.
		// Accept the same signed chain peers would use.
		const starts = [...(own === null ? [] : [own.publicKey]), ...history];
		for (const start of starts) {
			let current = start;
			for (const link of chain ?? []) {
				if (!samePublicKey(link.from, current)) continue;
				const valid = await verifySenderBinding(
					current,
					`identity-rotation:${current}`,
					link.to,
					link.signature,
				);
				if (!valid) throw new Error("invalid identity rotation");
				current = link.to;
				if (samePublicKey(current, identityKey)) return;
			}
		}
		// No local identity at all (legacy or test state): nothing to compare.
		if (own === null && history.length === 0) return;
		throw new SenderIdentityChangedError({
			fromId,
			own: true,
			pinnedIdentityKey: own?.publicKey ?? "",
			receivedIdentityKey: identityKey,
		});
	}

	const pinnedRaw = await metaRepo.getFor(scope, identityPin(fromId));
	const pinned = typeof pinnedRaw === "string" ? pinnedRaw : "";
	const trusted = stringKeys(
		await metaRepo.getFor(scope, identityTrust(fromId)),
	);
	const decision = await evaluatePeerIdentity(
		pinned,
		trusted,
		identityKey,
		chain,
	);
	if (decision === "trusted") return;
	if (decision === "changed") {
		throw new SenderIdentityChangedError({
			fromId,
			own: false,
			pinnedIdentityKey: pinned,
			receivedIdentityKey: identityKey,
		});
	}

	// Serialize the write with rotations and with a confirmation from another
	// tab. The decision is re-evaluated under the lock so a concurrent change
	// cannot be clobbered by data read before it.
	await withAccountKeyLock(scope, async () => {
		const pinnedNowRaw = await metaRepo.getFor(scope, identityPin(fromId));
		const pinnedNow = typeof pinnedNowRaw === "string" ? pinnedNowRaw : "";
		const trustedNow = stringKeys(
			await metaRepo.getFor(scope, identityTrust(fromId)),
		);
		const decisionNow = await evaluatePeerIdentity(
			pinnedNow,
			trustedNow,
			identityKey,
			chain,
		);
		if (decisionNow === "trusted") return;
		if (decisionNow === "changed") {
			throw new SenderIdentityChangedError({
				fromId,
				own: false,
				pinnedIdentityKey: pinnedNow,
				receivedIdentityKey: identityKey,
			});
		}
		await metaRepo.setNoNotifyFor(scope, identityPin(fromId), identityKey);
		await metaRepo.setNoNotifyFor(
			scope,
			identityTrust(fromId),
			decisionNow.trustedKeys,
		);
	});
}

// trustSenderIdentity accepts unsigned identity replacements after the user
// confirmed them. It is called once per sender from the banner, with every
// pending key of that sender, so one confirmation opens all of them.
//
// Historical identities stay in the trusted list so messages already signed by
// them keep verifying. That also lets a leaked old key sign new messages until
// the protocol carries a signed identity epoch; v3 has no such field yet.
export async function trustSenderIdentity(
	scope: string,
	fromId: string,
	identityKeys: string[],
	expectedPinnedIdentityKey = "",
): Promise<void> {
	const keys = uniqueKeys(identityKeys);
	if (scope === "" || fromId === "" || keys.length === 0) {
		throw new Error("cannot trust an empty sender identity");
	}
	let wrote = false;
	await withAccountKeyLock(scope, async () => {
		const pinnedRaw = await metaRepo.getFor(scope, identityPin(fromId));
		const pinned = typeof pinnedRaw === "string" ? pinnedRaw : "";
		const trusted = stringKeys(
			await metaRepo.getFor(scope, identityTrust(fromId)),
		);
		const untrusted = keys.filter(
			(key) =>
				!(pinned !== "" && samePublicKey(pinned, key)) &&
				!trusted.some((known) => samePublicKey(known, key)),
		);
		// Do not roll the pin back when the message that prompted the dialog is
		// older than a pin another tab already advanced. An already-trusted key
		// therefore never replaces the current pin.
		const pinStillExpected =
			pinned === "" ||
			expectedPinnedIdentityKey === "" ||
			samePublicKey(pinned, expectedPinnedIdentityKey);
		let nextPin = pinned;
		if (untrusted.length > 0 && pinStillExpected) {
			nextPin = keys[keys.length - 1];
		} else if (pinned === "") {
			nextPin = keys[keys.length - 1];
		}
		const merged = uniqueKeys([pinned, ...trusted, ...keys]);
		const pinChanged =
			nextPin !== "" && (pinned === "" || !samePublicKey(pinned, nextPin));
		const trustedChanged =
			merged.length !== trusted.length ||
			merged.some((key, index) => {
				const known = trusted[index];
				return known === undefined || !samePublicKey(key, known);
			});
		if (!pinChanged && !trustedChanged) return;
		if (pinChanged) {
			await metaRepo.setNoNotifyFor(scope, identityPin(fromId), nextPin);
		}
		await metaRepo.setNoNotifyFor(scope, identityTrust(fromId), merged);
		wrote = true;
	});
	if (!wrote) return;
	// Repaint the chat list previews and drop the cached undecryptable rows in
	// the active tab; the broadcast reaches the other tabs of this account.
	notify();
	postIdentityTrusted(scope, fromId);
}

function postIdentityTrusted(scope: string, fromId: string): void {
	if (typeof window === "undefined") return;
	window.dispatchEvent(
		new CustomEvent<IdentityTrustSignal>(IDENTITY_TRUST_EVENT, {
			detail: { scope, fromId, tabId: KEY_TAB_ID },
		}),
	);
	if (typeof BroadcastChannel === "undefined") return;
	try {
		const channel = new BroadcastChannel(IDENTITY_TRUST_CHANNEL);
		channel.postMessage({
			scope,
			fromId,
			tabId: KEY_TAB_ID,
		} satisfies IdentityTrustSignal);
		channel.close();
	} catch {
		// The local event already fixed this tab; other tabs retry on reload.
	}
}

function currentScope(): string | null {
	try {
		return getAccountScope();
	} catch {
		return null;
	}
}

// subscribeIdentityTrust notifies about confirmed identity changes in this tab
// and in the other tabs of the same account.
export function subscribeIdentityTrust(
	onTrust: (fromId: string) => void,
): () => void {
	if (typeof window === "undefined") return () => {};
	const onWindow = (event: Event) => {
		const detail = (event as CustomEvent<IdentityTrustSignal | undefined>)
			.detail;
		if (detail === undefined || detail.scope !== currentScope()) return;
		onTrust(detail.fromId);
	};
	window.addEventListener(IDENTITY_TRUST_EVENT, onWindow);

	let channel: BroadcastChannel | null = null;
	if (typeof BroadcastChannel !== "undefined") {
		channel = new BroadcastChannel(IDENTITY_TRUST_CHANNEL);
		channel.onmessage = (event: MessageEvent<unknown>) => {
			const data = event.data as Partial<IdentityTrustSignal> | null;
			if (
				typeof data?.scope !== "string" ||
				typeof data.fromId !== "string" ||
				data.tabId === KEY_TAB_ID ||
				data.scope !== currentScope()
			) {
				return;
			}
			onTrust(data.fromId);
		};
	}

	return () => {
		window.removeEventListener(IDENTITY_TRUST_EVENT, onWindow);
		channel?.close();
	};
}
