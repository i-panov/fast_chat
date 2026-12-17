import { searchChannels } from "@fastchat/shared/api";
import type { ChannelSearchResult } from "@fastchat/shared/types/api";
import { useEffect, useRef, useState } from "react";

export function useChannelSearch(params: { token: string; query: string }): {
	channels: ChannelSearchResult[];
	status: "idle" | "loading" | "error";
} {
	const { token, query } = params;
	const [channels, setChannels] = useState<ChannelSearchResult[]>([]);
	const [status, setStatus] = useState<"idle" | "loading" | "error">("idle");
	const seqRef = useRef(0);

	useEffect(() => {
		const seq = ++seqRef.current;
		const trimmed = query.trim();
		if (trimmed.length < 1) {
			setChannels([]);
			setStatus("idle");
			return;
		}
		setStatus("loading");
		const timer = setTimeout(() => {
			void searchChannels(token, trimmed)
				.then((response) => {
					if (seq !== seqRef.current) return;
					setChannels(response.channels);
					setStatus("idle");
				})
				.catch(() => {
					if (seq !== seqRef.current) return;
					setChannels([]);
					setStatus("error");
				});
		}, 250);
		return () => clearTimeout(timer);
	}, [token, query]);

	return { channels, status };
}
