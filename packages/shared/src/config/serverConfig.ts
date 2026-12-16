import { getConfig } from "../api/index.ts";

export interface ServerConfig {
	messageEditTTL: number;
	messageDeleteTTL: number;
	livekitEnabled?: boolean;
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
