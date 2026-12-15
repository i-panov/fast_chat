import { createFileRoute, redirect } from "@tanstack/react-router";
import { ChatPage } from "../pages/ChatPage.tsx";
import { readActiveToken } from "../utils/activeToken.ts";

export const Route = createFileRoute("/channel/$channelId")({
	beforeLoad: () => {
		if (readActiveToken() === null) {
			// eslint-disable-next-line @typescript-eslint/only-throw-error
			throw redirect({ to: "/login", search: { add: undefined } });
		}
	},
	component: ChatPage,
});
