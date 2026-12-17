import { useEffect, useState } from "react";
import { Linking } from "react-native";
import { inviteTokenFromUrl } from "./links.ts";

export function useInviteLink(loggedIn: boolean): {
	inviteToken: string | null;
	setInviteToken: (token: string | null) => void;
} {
	const [inviteToken, setInviteToken] = useState<string | null>(null);

	useEffect(() => {
		if (!loggedIn) {
			setInviteToken(null);
			return;
		}
		let alive = true;
		const handleUrl = (url: string | null | undefined) => {
			if (!alive || url === null || url === undefined) return;
			const token = inviteTokenFromUrl(url);
			if (token !== null) setInviteToken(token);
		};
		void Linking.getInitialURL()
			.then(handleUrl)
			.catch(() => undefined);
		const subscription = Linking.addEventListener("url", (event) => {
			handleUrl(event.url);
		});
		return () => {
			alive = false;
			subscription.remove();
		};
	}, [loggedIn]);

	return { inviteToken, setInviteToken };
}
