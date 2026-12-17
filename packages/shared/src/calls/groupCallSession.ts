import {
	getIdentityKeyPair,
	getMyKeyPair,
	getRecipientDeviceKeys,
} from "../e2ee/keys.ts";
import {
	type GroupCallEnvelope,
	type GroupCallKeyOwner,
	sealGroupCallKey,
} from "./groupCallKeys.ts";

const CSP_MESSAGE_PATTERN = /content security policy/i;

export function errorCode(error: unknown): string {
	if (typeof error === "object" && error !== null && "code" in error) {
		const code = (error as { code?: unknown }).code;
		if (typeof code === "string") {
			if (code === "group-call-full") return "full";
			if (code === "group-call-not-federated") return "notFederated";
			if (code === "group-call-has-bot") return "botMember";
			if (code === "group-call-unavailable") return "livekitDown";
			if (code === "group-call-ended") return "ended";
			if (code === "group-call-not-group") return "notGroup";
			if (code === "busy-caller") return "selfBusy";
			if (code === "busy-callee") return "busy";
		}
	}
	if (error instanceof Error) {
		if (error.message === "e2eeUnsupported") return "e2eeUnsupported";
		if (error.message === "noKeys") return "noKeys";
	}
	if (isSecurityError(error) && CSP_MESSAGE_PATTERN.test(error.message)) {
		return "csp";
	}
	if (error instanceof Error && CSP_MESSAGE_PATTERN.test(error.message)) {
		return "csp";
	}
	return "failed";
}

function isSecurityError(
	error: unknown,
): error is { name: "SecurityError"; message: string } {
	if (typeof error !== "object" || error === null) return false;
	const candidate = error as { name?: unknown; message?: unknown };
	return (
		candidate.name === "SecurityError" && typeof candidate.message === "string"
	);
}

export async function accountOwner(
	userId: string,
): Promise<GroupCallKeyOwner | null> {
	const [keys, identity] = await Promise.all([
		getMyKeyPair(),
		getIdentityKeyPair(),
	]);
	if (keys === null || identity === null) return null;
	return { ...keys, keyId: userId, identity };
}

export function keyBinding(callId: string, version: number): string {
	return `group-call:${callId}:${version}`;
}

export async function sealForMembers(
	token: string,
	key: Uint8Array,
	memberIds: string[],
	owner: GroupCallKeyOwner,
	binding: string,
): Promise<GroupCallEnvelope[]> {
	const deviceKeys = await getRecipientDeviceKeys(token, memberIds);
	const recipients = [...deviceKeys.values()].flat();
	return sealGroupCallKey(key, recipients, owner, binding);
}
