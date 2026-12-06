import { useEffect, useState } from "react";
import { getConfig } from "../api.ts";

interface ServerConfig {
	messageEditTTL: number;
	messageDeleteTTL: number;
	livekitEnabled?: boolean;
}

export function useServerConfig(token: string | null | undefined): {
	config: ServerConfig | null;
	loaded: boolean;
} {
	// The token is part of the state: switching accounts keeps the component
	// mounted, and the previous server's config must not leak into the new
	// one while its request is still in flight.
	const [state, setState] = useState<{
		token: string | null | undefined;
		config: ServerConfig | null;
		loaded: boolean;
	}>({ token, config: null, loaded: false });

	// getConfig is a public endpoint: the token only gates whether the page
	// needs the config, it is never sent with the request. There is
	// deliberately no "already fetched" ref: StrictMode mounts the effect
	// twice and a ref set before the response would make the second mount
	// skip the request, leaving config null forever (TTL 0, no editing).
	// Each run is identified by its own AbortController: a token change or an
	// unmount cancels the request, and the next run fetches again.
	useEffect(() => {
		if (!token) return;
		const ctrl = new AbortController();
		getConfig(ctrl.signal)
			.then((cfg) => {
				if (!ctrl.signal.aborted) {
					setState({ token, config: cfg, loaded: true });
				}
			})
			.catch(() => {
				// The hook falls back to a null config; the next token change
				// retries. Mark the attempt finished so the UI can show the
				// "SFU unavailable" state instead of treating it as loading.
				if (!ctrl.signal.aborted) {
					setState({ token, config: null, loaded: true });
				}
			});
		return () => ctrl.abort();
	}, [token]);

	// Until the request of *this* token lands, the hook reports "not loaded"
	// and no config, so the UI never mixes two accounts or servers.
	const current = state.token === token ? state : null;

	return {
		config: token ? (current?.config ?? null) : null,
		loaded: token ? (current?.loaded ?? false) : false,
	};
}
