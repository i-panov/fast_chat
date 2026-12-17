import {
	type ChatSubmitDeps,
	sendFromComposer,
} from "@fastchat/shared/chat/submit";
import { useCallback, useEffect, useRef } from "react";

export function useChatSubmit(
	deps: ChatSubmitDeps,
): (e: React.FormEvent<HTMLFormElement>) => Promise<void> {
	const latestRef = useRef(deps);
	useEffect(() => {
		latestRef.current = deps;
	});

	const sendingRef = useRef(false);

	return useCallback(async (e: React.FormEvent<HTMLFormElement>) => {
		e.preventDefault();
		const current = latestRef.current;
		if (!current.token || !current.user) return;
		if (sendingRef.current) return;
		sendingRef.current = true;
		try {
			await sendFromComposer(current, () => latestRef.current);
		} finally {
			sendingRef.current = false;
		}
	}, []);
}
