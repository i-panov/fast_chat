import { createFileRoute, redirect } from "@tanstack/react-router";
import { ChatPage } from "../pages/ChatPage.tsx";
import { readActiveToken } from "../utils/activeToken.ts";

// All chat-facing URLs share one layout component: switching between the list,
// a direct chat, a group, a channel or Favorites must not unmount ChatPage.
// A remount would reconnect SSE, drop page-local state and re-run the E2EE key
// bootstrap (prompting for a new key again after the user dismissed it).
export const Route = createFileRoute("/_chat")({
	beforeLoad: () => {
		if (readActiveToken() === null) {
			// TanStack Router requires throwing a redirect() object; this
			// is framework control flow, not an application error.
			// eslint-disable-next-line @typescript-eslint/only-throw-error
			throw redirect({ to: "/login", search: { add: undefined } });
		}
	},
	component: ChatPage,
});
