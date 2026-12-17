const SERVER_ADDRESS_KEY = "fastchat.serverAddress";

export interface ServerAddressStore {
	getItem(key: string): Promise<string | null>;
	setItem(key: string, value: string): Promise<void>;
	deleteItem(key: string): Promise<void>;
}

// The server address is user-entered on first launch and persisted locally;
// it is never baked into the APK. An empty value means "not configured yet"
// and the app must show the server-address screen instead of login.
let cachedAddress: string | null = null;

export function normalizeServerAddress(raw: string): string | null {
	const trimmed = raw.trim().replace(/\/+$/, "");
	if (trimmed === "") return null;
	try {
		const url = new URL(trimmed);
		if (url.protocol !== "https:" && url.protocol !== "http:") return null;
		if (url.username !== "" || url.password !== "") return null;
		if (url.search !== "" || url.hash !== "") return null;
		// Keep only scheme + host (+ path prefix), no trailing slash.
		const base = `${url.protocol}//${url.host}${url.pathname.replace(/\/+$/, "")}`;
		return base;
	} catch {
		return null;
	}
}

export async function loadServerAddress(
	store: ServerAddressStore,
): Promise<string | null> {
	try {
		const stored = await store.getItem(SERVER_ADDRESS_KEY);
		cachedAddress = normalizeServerAddress(stored ?? "");
	} catch {
		cachedAddress = null;
	}
	return cachedAddress;
}

export async function saveServerAddress(
	store: ServerAddressStore,
	address: string,
): Promise<string | null> {
	const normalized = normalizeServerAddress(address);
	if (normalized === null) return null;
	cachedAddress = normalized;
	try {
		await store.setItem(SERVER_ADDRESS_KEY, normalized);
	} catch {
		// The choice still applies for the current process.
	}
	return normalized;
}

export async function clearServerAddress(
	store: ServerAddressStore,
): Promise<void> {
	cachedAddress = null;
	try {
		await store.deleteItem(SERVER_ADDRESS_KEY);
	} catch {
		// Ignore: in-memory state is already cleared.
	}
}

export function getCachedServerAddress(): string | null {
	return cachedAddress;
}

export function __setCachedServerAddressForTests(address: string | null): void {
	cachedAddress = address === null ? null : normalizeServerAddress(address);
}

export const SERVER_ADDRESS_STORAGE_KEY = SERVER_ADDRESS_KEY;
