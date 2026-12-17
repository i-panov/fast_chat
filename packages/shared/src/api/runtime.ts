// The API layer is platform-neutral: every host configures the base URL,
// fetch implementation and the auth callbacks it can support. The web host
// keeps same-origin relative URLs and its cross-tab token events; a native
// host passes its server base URL and its own session hooks.
export type ApiFetch = (input: string, init?: RequestInit) => Promise<Response>;

export interface ApiRuntimeConfig {
	baseUrl: string | (() => string);
	fetch: ApiFetch;
	/** Called when a 401 cannot be resolved by a rotated token. */
	onUnauthorized?: (token: string) => void;
	/** Returns a newer token for `token` if another tab already rotated it. */
	replacementToken?: (token: string) => string | undefined;
}

function defaultFetch(input: string, init?: RequestInit): Promise<Response> {
	return globalThis.fetch(input, init);
}

const defaultConfig: ApiRuntimeConfig = {
	baseUrl: "",
	fetch: defaultFetch,
};

let currentConfig: ApiRuntimeConfig = { ...defaultConfig };

export function configureApi(partial: Partial<ApiRuntimeConfig>): void {
	currentConfig = { ...currentConfig, ...partial };
}

export function resetApiConfig(): void {
	currentConfig = { ...defaultConfig };
}

export function getApiConfig(): ApiRuntimeConfig {
	return currentConfig;
}

export function apiUrl(path: string): string {
	const value = currentConfig.baseUrl;
	const base = typeof value === "function" ? value() : value;
	if (base === "") return path;
	let end = base.length;
	while (end > 0 && base.charCodeAt(end - 1) === 47) end -= 1;
	const prefix = base.slice(0, end);
	return path.startsWith("/") ? `${prefix}${path}` : `${prefix}/${path}`;
}
