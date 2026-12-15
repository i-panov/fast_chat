import type { SessionsResponse, User, VerifyCodeResult } from "../types/api.ts";
import { request } from "./client.ts";

export function sendCode(email: string) {
	return request<{ status: string; debugCode?: string }>(
		"/api/auth/send-code",
		undefined,
		{ method: "POST", body: JSON.stringify({ email }) },
	);
}

export interface DevicePayload {
	deviceId?: string;
	deviceName?: string;
}

export function verifyCode(
	email: string,
	code: string,
	device: DevicePayload = {},
) {
	return request<VerifyCodeResult>("/api/auth/verify-code", undefined, {
		method: "POST",
		body: JSON.stringify({ email, code, ...device }),
	});
}

export function completeRegistration(
	setupToken: string,
	nick: string,
	device: DevicePayload = {},
	displayName = nick,
) {
	return request<{
		user: User;
		token: string;
		expiresAt: string;
		sessionId?: string;
		deviceId?: string;
	}>("/api/auth/complete-registration", undefined, {
		method: "POST",
		body: JSON.stringify({
			setupToken,
			username: nick,
			displayName,
			...device,
		}),
	});
}

export function refreshToken(token: string) {
	return request<{ token: string; expiresAt: string; sessionId?: string }>(
		"/api/auth/refresh-token",
		token,
		{ method: "POST" },
	);
}

export function getSessions(token: string) {
	return request<SessionsResponse>("/api/sessions", token);
}

export function revokeDeviceSession(token: string, sessionId: string) {
	return request<{ status: string }>(
		`/api/sessions/${encodeURIComponent(sessionId)}`,
		token,
		{ method: "DELETE" },
	);
}

export function logoutAllSessions(token: string) {
	return request<{ status: string }>("/api/auth/logout-all", token, {
		method: "POST",
	});
}

// revokeSession revokes the session token on the server. The local session
// is removed by the caller; the call is best effort, because a logout that
// fails on the network must still end the session locally.
export async function revokeSession(token: string): Promise<void> {
	try {
		await request<{ status: string }>("/api/auth/logout", token, {
			method: "POST",
		});
	} catch {
		// The token stays valid until it expires; the local session is gone
		// either way.
	}
}

export function sseAuth(connectionId: string, token: string) {
	// The token travels in the body (the stream is bound by connectionId),
	// but request() also needs it to apply the 401 policy: a revoked session
	// must emit `unauthorized` and stop the reconnect loop instead of
	// hammering the server with a dead token forever.
	return request<{ status: string }>("/api/auth/sse-auth", token, {
		method: "POST",
		body: JSON.stringify({ connectionId, token }),
	});
}
