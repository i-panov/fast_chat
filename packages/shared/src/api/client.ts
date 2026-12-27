import { apiUrl, getApiConfig } from "./runtime.ts";

const HTTP_UNAUTHORIZED = 401;
const REQUEST_TIMEOUT_MS = 30_000;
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

function canonicalHeaderName(name: string): string {
	const lower = name.toLowerCase();
	if (lower === "authorization") return "Authorization";
	if (lower === "content-type") return "Content-Type";
	return lower;
}

function hasHeader(headers: Record<string, string>, name: string): boolean {
	const lower = name.toLowerCase();
	return Object.keys(headers).some((key) => key.toLowerCase() === lower);
}

// BuildHeaders keeps one case-insensitive entry per header name. Explicit
// caller headers win; otherwise we add the session token and JSON content
// type. Output stays a plain object for existing tests and simple hosts.
function buildHeaders(
	init: RequestInit | undefined,
	token: string | undefined,
): Record<string, string> {
	const headers: Record<string, string> = {};
	if (init?.headers !== undefined) {
		new Headers(init.headers).forEach((value, key) => {
			headers[canonicalHeaderName(key)] = value;
		});
	}
	if (token !== undefined && !hasHeader(headers, "Authorization")) {
		headers.Authorization = `Bearer ${token}`;
	}
	const isFormData =
		typeof FormData !== "undefined" && init?.body instanceof FormData;
	if (!isFormData && !hasHeader(headers, "Content-Type")) {
		headers["Content-Type"] = "application/json";
	}
	return headers;
}

export async function request<T>(
	path: string,
	token: string | undefined,
	init?: RequestInit,
	retryOnRotatedToken = true,
): Promise<T> {
	const mergedHeaders = buildHeaders(init, token);
	const config = getApiConfig();
	// A hung request without a caller AbortSignal would block the outbox and
	// every UI wait forever. Bound default requests with a timeout; callers
	// that pass an explicit signal already own cancellation.
	const timeoutController =
		init?.signal === undefined ? new AbortController() : null;
	const timeoutTimer =
		timeoutController === null
			? null
			: setTimeout(() => {
					timeoutController.abort();
				}, REQUEST_TIMEOUT_MS);
	let res: Response;
	try {
		res = await config.fetch(apiUrl(path), {
			...init,
			headers: mergedHeaders,
			...(timeoutController === null
				? {}
				: { signal: timeoutController.signal }),
		});
	} finally {
		if (timeoutTimer !== null) clearTimeout(timeoutTimer);
	}
	if (res.status === HTTP_UNAUTHORIZED) {
		const replacement =
			token === undefined ? undefined : config.replacementToken?.(token);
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
			config.onUnauthorized?.(token);
		}
		throw new Error("unauthorized");
	}
	if (!res.ok) {
		const body = (await res.json().catch(() => ({}))) as Record<string, string>;
		const retryAfter = res.headers.get("Retry-After");
		const suffix = retryAfter === null ? "" : ` retry-after:${retryAfter}`;
		throw new ApiError(
			res.status,
			`http ${res.status}: ${body.error ?? ""}${suffix}`,
			body.code,
		);
	}
	return res.json() as Promise<T>;
}
