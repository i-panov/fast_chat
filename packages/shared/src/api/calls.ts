import type {
	CallInfo,
	CallProof,
	GroupCall,
	GroupCallEnvelopes,
	ICEConfig,
} from "../types/api.ts";
import { request } from "./client.ts";

export function startCall(
	token: string,
	chatId: string,
	offer: string,
	proof?: CallProof,
) {
	return request<{
		callId: string;
		state: string;
		iceServers?: ICEConfig;
	}>("/api/calls", token, {
		method: "POST",
		body: JSON.stringify({
			chatId,
			offer,
			...(proof
				? {
						fromIdentityKey: proof.identityKey,
						offerSignature: proof.signature,
					}
				: {}),
		}),
	});
}

export function acceptCall(
	token: string,
	callId: string,
	answer: string,
	proof?: CallProof,
) {
	return request<{
		callId: string;
		state: string;
		iceServers?: ICEConfig;
	}>(`/api/calls/${encodeURIComponent(callId)}/accept`, token, {
		method: "POST",
		body: JSON.stringify({
			answer,
			...(proof
				? {
						fromIdentityKey: proof.identityKey,
						answerSignature: proof.signature,
					}
				: {}),
		}),
	});
}

export function rejectCall(token: string, callId: string) {
	return request<{ status: string }>(
		`/api/calls/${encodeURIComponent(callId)}/reject`,
		token,
		{
			method: "POST",
		},
	);
}

export function hangupCall(token: string, callId: string, reason?: string) {
	return request<{ status: string }>(
		`/api/calls/${encodeURIComponent(callId)}/hangup`,
		token,
		{
			method: "POST",
			body: JSON.stringify({ reason }),
		},
	);
}

// hangupCallOnLeave ends the call when the page goes away. The request must
// survive the unload of the page, so it is sent with keepalive.
export function hangupCallOnLeave(token: string, callId: string) {
	return request<{ status: string }>(
		`/api/calls/${encodeURIComponent(callId)}/hangup`,
		token,
		{
			method: "POST",
			body: JSON.stringify({ reason: "peer-left" }),
			keepalive: true,
		},
	).catch(() => undefined);
}

// sendCallIce forwards an ICE candidate. The candidate travels as it comes
// from the browser: the other side hands it to its own connection.
export interface IceCandidateInit {
	candidate?: string;
	sdpMid?: string | null;
	sdpMLineIndex?: number | null;
	usernameFragment?: string | null;
}

export function sendCallIce(
	token: string,
	callId: string,
	candidate: IceCandidateInit,
) {
	return request<{ status: string }>(
		`/api/calls/${encodeURIComponent(callId)}/ice`,
		token,
		{
			method: "POST",
			body: JSON.stringify({ candidate }),
		},
	);
}

export function getCurrentCall(token: string) {
	return request<CallInfo>("/api/calls/current", token);
}

// --- Group calls ----------------------------------------------------------

export function joinGroupCall(token: string, chatId: string) {
	return request<{ call: GroupCall; token: string; livekitUrl: string }>(
		`/api/chats/${encodeURIComponent(chatId)}/group-call/join`,
		token,
		{ method: "POST" },
	);
}

export function getChatGroupCall(token: string, chatId: string) {
	return request<{ call?: GroupCall }>(
		`/api/chats/${encodeURIComponent(chatId)}/group-call`,
		token,
	);
}

export function getGroupCall(token: string, callId: string) {
	return request<{ call: GroupCall }>(
		`/api/group-calls/${encodeURIComponent(callId)}`,
		token,
	);
}

export function putGroupCallKey(
	token: string,
	callId: string,
	version: number,
	envelopes: GroupCallEnvelopes,
) {
	return request<{ status: string }>(
		`/api/group-calls/${encodeURIComponent(callId)}/key`,
		token,
		{
			method: "PUT",
			body: JSON.stringify({ version, envelopes }),
		},
	);
}

export function getGroupCallKey(token: string, callId: string) {
	return request<{ version: number; envelopes: GroupCallEnvelopes }>(
		`/api/group-calls/${encodeURIComponent(callId)}/key`,
		token,
	);
}

export function getIceServers(token: string) {
	return request<ICEConfig>("/api/ice", token);
}
