import {
	fetchServerConfig,
	type ServerConfigSnapshot,
	serverConfigForToken,
} from "@fastchat/shared/config/serverConfig";
import { useEffect, useState } from "react";

export function useServerConfig(token: string | null | undefined): {
	config: ReturnType<typeof serverConfigForToken>["config"];
	loaded: boolean;
} {
	const [state, setState] = useState<ServerConfigSnapshot>({
		token,
		config: null,
		loaded: false,
	});

	useEffect(() => {
		if (!token) return;
		const ctrl = new AbortController();
		void fetchServerConfig(ctrl.signal).then((config) => {
			if (!ctrl.signal.aborted) {
				setState({ token, config, loaded: true });
			}
		});
		return () => ctrl.abort();
	}, [token]);

	return serverConfigForToken(state, token);
}
