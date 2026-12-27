import { useEffect, useRef } from "react";
import { Linking } from "react-native";
import { consumeNativeCallAction } from "../../modules/fastchat-unified-push/index.ts";
import { subscribeNotificationTaps } from "../platform/localNotifications.ts";
import { callActionFromUrl, chatIdFromUrl } from "./links.ts";

type DeepLinkArgs = {
	enabled: boolean;
	onOpenChat: (chatId: string) => void;
	onInvite: (token: string) => void;
	onCallAction?: (
		action: "accept" | "decline" | "join",
		callId: string,
		chatId: string | null,
	) => void;
};

// Native notification taps arrive as Linking URLs (warm start fires the "url"
// event, cold start surfaces through getInitialURL). Callbacks are kept in a
// ref so the subscription lives as long as `enabled` stays true: recreating it
// on every render missed warm-start taps and replayed the initial URL in a
// state-update loop.
export function useNotificationDeepLinks(args: DeepLinkArgs): void {
	const { enabled } = args;
	const callbacksRef = useRef(args);
	callbacksRef.current = args;

	useEffect(() => {
		if (!enabled) return;
		let alive = true;
		const unsubscribeTaps = subscribeNotificationTaps((target) => {
			if (!alive) return;
			if (target.kind === "chat")
				callbacksRef.current.onOpenChat(target.chatId);
			if (target.kind === "invite") {
				callbacksRef.current.onInvite(target.token);
			}
		});
		const handleUrl = (url: string | null | undefined) => {
			if (!alive || url === null || url === undefined) return;
			const call = callActionFromUrl(url);
			if (call !== null) {
				if (call.chatId !== null && call.chatId !== "") {
					callbacksRef.current.onOpenChat(call.chatId);
				}
				if (call.action !== "open") {
					// Only notification PendingIntents carry a one-time native
					// nonce. An external fastchat:// link must not accept or
					// join a call with microphone/camera.
					const trusted = consumeNativeCallAction(
						call.callId,
						call.action,
						call.nonce,
					);
					if (trusted) {
						callbacksRef.current.onCallAction?.(
							call.action,
							call.callId,
							call.chatId,
						);
					}
				}
				return;
			}
			const chatId = chatIdFromUrl(url);
			if (chatId !== null) callbacksRef.current.onOpenChat(chatId);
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
	}, [enabled]);
}
