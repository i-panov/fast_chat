import { getConfig } from "../api/index.ts";

// Matches the backend's uploads.max_file_bytes default; used as a safe
// client-side fallback while /api/config is unavailable or older servers do
// not send maxFileBytes.
export const DEFAULT_MAX_FILE_BYTES = 2 * 1024 * 1024 * 1024;

export interface ServerConfig {
	messageEditTTL: number;
	messageDeleteTTL: number;
	livekitEnabled?: boolean;
	maxFileBytes?: number;
}

export interface ServerConfigSnapshot {
	token: string | null | undefined;
	config: ServerConfig | null;
	loaded: boolean;
}

// fetchServerConfig treats a failed config request as a null config so the
// UI can fall back instead of staying in its loading state forever.
export async function fetchServerConfig(
	signal?: AbortSignal,
): Promise<ServerConfig | null> {
	try {
		return await getConfig(signal);
	} catch {
		return null;
	}
}

// serverConfigForToken hides a snapshot that belongs to another token until
// the matching request lands.
export function serverConfigForToken(
	state: ServerConfigSnapshot,
	token: string | null | undefined,
): { config: ServerConfig | null; loaded: boolean } {
	const current = state.token === token ? state : null;
	return {
		config: token ? (current?.config ?? null) : null,
		loaded: token ? (current?.loaded ?? false) : false,
	};
}
