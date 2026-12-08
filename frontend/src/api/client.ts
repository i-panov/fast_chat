import { emitUnauthorized, replacementToken } from "../utils/authEvents.ts";

const HTTP_UNAUTHORIZED = 401;
export const KEY_BACKUP_ENDPOINT = "/api/users/key-backup";

// ApiError is the refusal of the server with the status the interface needs
// to tell a peer that is busy (409) from a request that is not allowed (403),
// and with the machine-readable reason when the status alone is not enough
// (the two sides of a busy call share the 409). The message keeps the
// `http <status>: ...` shape the rest of the code reads.
export class ApiError extends Error {
	readonly status: number;
	readonly code: string | undefined;

	constructor(status: number, message: string, code?: string) {
		super(message);
		this.name = "ApiError";
		this.status = status;
		this.code = code;
	}
}

export async function request<T>(
	path: string,
	token: string | undefined,
	init?: RequestInit,
	retryOnRotatedToken = true,
): Promise<T> {
	const headers: Record<string, string> = {};
	if (token !== undefined) {
		headers.Authorization = `Bearer ${token}`;
	}
	if (!(init?.body instanceof FormData)) {
		headers["Content-Type"] = "application/json";
	}
	const headersInit = init?.headers;
	const initHeaders: Record<string, string> =
		headersInit instanceof Headers
			? Object.fromEntries(headersInit.entries())
			: Array.isArray(headersInit)
				? Object.fromEntries(new Headers(headersInit).entries())
				: { ...headersInit };
	const mergedHeaders = { ...initHeaders, ...headers };
	const res = await fetch(path, { ...init, headers: mergedHeaders });
	if (res.status === HTTP_UNAUTHORIZED) {
		const replacement =
			token === undefined ? undefined : replacementToken(token);
		if (
			retryOnRotatedToken &&
			token !== undefined &&
			replacement !== undefined &&
			replacement !== token
		) {
			// Another tab refreshed the same session while this request was
			// in flight. Retry once with the token it stored.
			return request(path, replacement, init, false);
		}
		if (token !== undefined) {
			emitUnauthorized(token);
		}
		throw new Error("unauthorized");
	}
	if (!res.ok) {
		const body = (await res.json().catch(() => ({}))) as Record<string, string>;
		const retryAfter = res.headers.get("Retry-After");
		const suffix = retryAfter !== null ? ` retry-after:${retryAfter}` : "";
		throw new ApiError(
			res.status,
			`http ${res.status}: ${body.error ?? ""}${suffix}`,
			body.code,
		);
	}
	return res.json() as Promise<T>;
}
