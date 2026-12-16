import {
	MessageSearchController,
	type MessageSearchResults,
} from "@fastchat/shared/search/messageSearch";
import { useCallback, useEffect, useRef, useState } from "react";
import type { ChannelSearchResult, User } from "../types/api.ts";

export interface UseMessageSearchReturn {
	searchQuery: string;
	searchResults: User[];
	channelResults: ChannelSearchResult[];
	showSearchResults: boolean;
	handleSearchChange: (value: string) => void;

	pendingChatWith: string | null;
	pendingChatNick: string | null;
	pendingChatIsBot: boolean;
	selectPendingChat: (
		withUserId: string,
		withUserNick: string,
		isBot?: boolean,
	) => void;
	clearPendingChat: () => void;
}

export function useMessageSearch(
	token: string | undefined,
): UseMessageSearchReturn {
	const [searchQuery, setSearchQuery] = useState("");
	const [searchResults, setSearchResults] = useState<User[]>([]);
	const [channelResults, setChannelResults] = useState<ChannelSearchResult[]>(
		[],
	);
	const [showSearchResults, setShowSearchResults] = useState(false);
	const [pendingChatWith, setPendingChatWith] = useState<string | null>(null);
	const [pendingChatNick, setPendingChatNick] = useState<string | null>(null);
	const [pendingChatIsBot, setPendingChatIsBot] = useState(false);
	const controllerRef = useRef<MessageSearchController | null>(null);
	if (controllerRef.current === null) {
		controllerRef.current = new MessageSearchController();
	}

	const applyResults = useCallback((results: MessageSearchResults) => {
		setSearchResults(results.users);
		setChannelResults(results.channels);
		setShowSearchResults(results.showResults);
	}, []);

	const handleSearchChange = useCallback(
		(value: string) => {
			setSearchQuery(value);
			controllerRef.current?.change(token, value, {
				onResults: applyResults,
			});
		},
		[token, applyResults],
	);

	useEffect(() => {
		const controller = controllerRef.current;
		return () => controller?.dispose();
	}, []);

	// Results and a pending private chat belong to the account that searched:
	// a token/account change must not leave another user's list on screen.
	// biome-ignore lint/correctness/useExhaustiveDependencies: token is the reset trigger, not a value read here
	useEffect(() => {
		controllerRef.current?.reset();
		setSearchQuery("");
		setSearchResults([]);
		setChannelResults([]);
		setShowSearchResults(false);
		setPendingChatWith(null);
		setPendingChatNick(null);
		setPendingChatIsBot(false);
	}, [token]);

	const selectPendingChat = useCallback(
		(withUserId: string, withUserNick: string, isBot = false) => {
			setPendingChatWith(withUserId);
			setPendingChatNick(withUserNick);
			setPendingChatIsBot(isBot);
		},
		[],
	);

	const clearPendingChat = useCallback(() => {
		setPendingChatWith(null);
		setPendingChatNick(null);
	}, []);

	return {
		searchQuery,
		searchResults,
		channelResults,
		showSearchResults,
		handleSearchChange,
		pendingChatWith,
		pendingChatNick,
		pendingChatIsBot,
		selectPendingChat,
		clearPendingChat,
	};
}
