import type { NetworkPort } from "@fastchat/shared/ports/platform";

export const webNetwork: NetworkPort = {
	isOnline() {
		return typeof navigator === "undefined" || navigator.onLine !== false;
	},
	onOnline(listener) {
		if (typeof window === "undefined") return null;
		window.addEventListener("online", listener, { once: true });
		return () => window.removeEventListener("online", listener);
	},
};
