import { createRouter } from "@tanstack/react-router";
import { routeTree } from "./routeTree.gen.ts";

declare module "@tanstack/react-router" {
	interface Register {
		router: typeof router;
	}
}

export const router = createRouter({
	routeTree,
	defaultPreload: "intent",
	// Preloaded route data stays fresh for 30 s: going back and forth
	// between chats must not refetch on every intent preload.
	defaultPreloadStaleTime: 30_000,
});

export function getRouter() {
	return router;
}
