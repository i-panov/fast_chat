import type {
	CallAcceptedPayload,
	CallIncomingPayload,
	ICEConfig,
} from "../types/api.ts";

export interface IceServerLike {
	urls: string | string[];
	username?: string;
	credential?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null;
}

function isNonEmptyString(value: unknown): value is string {
	return typeof value === "string" && value !== "";
}

function isStringArray(value: unknown): value is string[] {
	return (
		Array.isArray(value) && value.every((item) => typeof item === "string")
	);
}

const ICE_URL_RE = /^(?:stuns?|turns?):\S+$/i;

// isAllowedIceUrl accepts only the schemes a WebRTC ICE server can use.
// Anything else (http:, ws:, file:, javascript:, ...) is rejected before it
// reaches RTCPeerConnection.
export function isAllowedIceUrl(url: string): boolean {
	return ICE_URL_RE.test(url.trim());
}

function isAllowedUrlList(value: unknown): value is string[] {
	return isStringArray(value) && value.every(isAllowedIceUrl);
}

// isICEConfig tells whether a value carries ICE servers of the peer. A broken
// federated payload must not break the call: local servers alone still connect
// calls inside one network.
export function isICEConfig(value: unknown): value is ICEConfig {
	if (!isRecord(value)) return false;
	if (!isAllowedUrlList(value.stun)) return false;
	if (!Array.isArray(value.turn)) return false;
	return value.turn.every(
		(turn) =>
			isRecord(turn) &&
			isAllowedUrlList(turn.urls) &&
			typeof turn.username === "string" &&
			typeof turn.credential === "string",
	);
}

export function isIncomingCallPayload(
	data: unknown,
): data is CallIncomingPayload {
	if (!isRecord(data)) return false;
	if (!isNonEmptyString(data.callId)) return false;
	if (typeof data.chatId !== "string") return false;
	if (!isNonEmptyString(data.offer)) return false;
	if (!isRecord(data.from)) return false;
	if (!isNonEmptyString(data.from.id)) return false;
	if (typeof data.from.nick !== "string") return false;
	if (data.iceServers != null && !isICEConfig(data.iceServers)) return false;
	if (
		data.fromIdentityKey !== undefined &&
		!isNonEmptyString(data.fromIdentityKey)
	) {
		return false;
	}
	if (
		data.offerSignature !== undefined &&
		!isNonEmptyString(data.offerSignature)
	) {
		return false;
	}
	return true;
}

export function isAcceptedCallPayload(
	data: unknown,
): data is CallAcceptedPayload {
	if (!isRecord(data)) return false;
	if (!isNonEmptyString(data.callId)) return false;
	if (data.answer !== undefined && !isNonEmptyString(data.answer)) return false;
	if (data.fromId !== undefined && !isNonEmptyString(data.fromId)) return false;
	if (
		data.fromIdentityKey !== undefined &&
		!isNonEmptyString(data.fromIdentityKey)
	) {
		return false;
	}
	if (
		data.answerSignature !== undefined &&
		!isNonEmptyString(data.answerSignature)
	) {
		return false;
	}
	return data.iceServers == null || isICEConfig(data.iceServers);
}

export function isEndedCallPayload(data: unknown): boolean {
	return isRecord(data) && isNonEmptyString(data.callId);
}

export function isIceCallPayload(data: unknown): boolean {
	if (!isRecord(data)) return false;
	return (
		isRecord(data.candidate) &&
		(data.callId === undefined || typeof data.callId === "string")
	);
}

// unionIceServers merges local and peer relays: each side only reaches its
// own TURN server, so a federated connection needs both.
export function unionIceServers(
	local: ICEConfig,
	remote?: ICEConfig,
): IceServerLike[] {
	const filterUrls = (urls: string[]): string[] =>
		urls.filter((url) => isAllowedIceUrl(url));
	return [
		...filterUrls(local.stun).map((url) => ({ urls: url })),
		...filterUrls(remote?.stun ?? []).map((url) => ({ urls: url })),
		...local.turn
			.map((turn) => ({
				urls: filterUrls(turn.urls),
				username: turn.username,
				credential: turn.credential,
			}))
			.filter((turn) => turn.urls.length > 0),
		...(remote?.turn ?? [])
			.map((turn) => ({
				urls: filterUrls(turn.urls),
				username: turn.username,
				credential: turn.credential,
			}))
			.filter((turn) => turn.urls.length > 0),
	];
}
