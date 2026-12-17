import { TypingController } from "@fastchat/shared/realtime/typing";
import { useCallback, useEffect, useRef, useState } from "react";
import type { TypingPayload } from "../types/api.ts";

interface UseTypingParams {
	token: string | undefined;
}

interface UseTypingReturn {
	typingUsers: Record<string, TypingPayload[]>;
	handleTyping: (chatId: string, active: boolean) => void;
	clearTyping: (chatId: string, userId: string) => void;
	addTypingUser: (payload: TypingPayload) => void;
}

export function useTyping({ token }: UseTypingParams): UseTypingReturn {
	const [typingUsers, setTypingUsers] = useState<
		Record<string, TypingPayload[]>
	>({});
	const controllerRef = useRef<TypingController | null>(null);
	if (controllerRef.current === null) {
		controllerRef.current = new TypingController(token, setTypingUsers);
	}

	useEffect(() => {
		controllerRef.current?.setToken(token);
	}, [token]);

	const handleTyping = useCallback((chatId: string, active: boolean) => {
		controllerRef.current?.handleTyping(chatId, active);
	}, []);

	const clearTyping = useCallback((chatId: string, userId: string) => {
		controllerRef.current?.clearTyping(chatId, userId);
	}, []);

	const addTypingUser = useCallback((payload: TypingPayload) => {
		controllerRef.current?.addTypingUser(payload);
	}, []);

	useEffect(() => {
		const controller = controllerRef.current;
		return () => controller?.dispose();
	}, []);

	return {
		typingUsers,
		handleTyping,
		clearTyping,
		addTypingUser,
	};
}
