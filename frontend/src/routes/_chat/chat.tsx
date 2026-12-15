import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/_chat/chat")({
	validateSearch: (search: Record<string, unknown>) => ({
		chatId: typeof search.chatId === "string" ? search.chatId : undefined,
		threadId: typeof search.threadId === "string" ? search.threadId : undefined,
	}),
});
