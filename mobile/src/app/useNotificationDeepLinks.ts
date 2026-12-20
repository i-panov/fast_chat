import { useEffect } from "react";
import { Linking } from "react-native";
import { subscribeNotificationTaps } from "../platform/localNotifications.ts";
import { callActionFromUrl, chatIdFromUrl } from "./links.ts";

export function useNotificationDeepLinks(args: {
	enabled: boolean;
	onOpenChat: (chatId: string) => void;
	onInvite: (token: string) => void;
	onCallAction?: (
		action: "accept" | "decline" | "join",
		callId: string,
		chatId: string | null,
	) => void;
}): void {
	const { enabled, onInvite, onOpenChat, onCallAction } = args;
	useEffect(() => {
		if (!enabled) return;
		let alive = true;
		const unsubscribeTaps = subscribeNotificationTaps((target) => {
			if (target.kind === "chat") onOpenChat(target.chatId);
			if (target.kind === "invite") onInvite(target.token);
		});
		const handleUrl = (url: string | null | undefined) => {
			if (!alive || url === null || url === undefined) return;
			const call = callActionFromUrl(url);
			if (call !== null) {
				if (call.chatId !== null && call.chatId !== "") {
					onOpenChat(call.chatId);
				}
				if (call.action !== "open") {
					onCallAction?.(call.action, call.callId, call.chatId);
				}
				return;
			}
			const chatId = chatIdFromUrl(url);
			if (chatId !== null) onOpenChat(chatId);
		};
		void Linking.getInitialURL()
			.then(handleUrl)
			.catch(() => undefined);
		const subscription = Linking.addEventListener("url", (event) => {
			handleUrl(event.url);
		});
		return () => {
			alive = false;
			unsubscribeTaps();
			subscription.remove();
		};
	}, [enabled, onInvite, onOpenChat, onCallAction]);
}
