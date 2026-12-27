import { getApiConfig } from "../api/runtime.ts";

// trustedOrigin returns the origin that is allowed to receive the session
// bearer token. On the web it is the page origin (relative URLs and same-origin
// API paths); on native hosts without `location` it falls back to the
// configured API base URL.
export function trustedOrigin(): string | null {
	const location = (globalThis as { location?: { origin?: string } }).location;
	if (typeof location?.origin === "string" && location.origin !== "null") {
		return location.origin;
	}
	try {
		const raw = getApiConfig().baseUrl;
		const base = typeof raw === "function" ? raw() : raw;
		if (base === "") return null;
		return new URL(base).origin;
	} catch {
		return null;
	}
}

// isTrustedSameOriginUrl tells whether attaching Authorization to this URL is
// safe: a server-controlled absolute URL on another host would leak the
// bearer token to that host.
export function isTrustedSameOriginUrl(
	url: string,
	expectedOrigin: string | null = trustedOrigin(),
): boolean {
	if (expectedOrigin === null) return false;
	try {
		const parsed = new URL(url, expectedOrigin);
		return (
			(parsed.protocol === "http:" || parsed.protocol === "https:") &&
			parsed.origin === expectedOrigin
		);
	} catch {
		return false;
	}
}

// authHeadersForUrl adds the Authorization header only for same-origin URLs.
export function authHeadersForUrl(
	url: string,
	token: string | undefined,
	headers: Record<string, string> = {},
): Record<string, string> {
	const out = { ...headers };
	if (token !== undefined && token !== "" && isTrustedSameOriginUrl(url)) {
		out.Authorization = `Bearer ${token}`;
	}
	return out;
}
