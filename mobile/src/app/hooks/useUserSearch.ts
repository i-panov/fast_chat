import { searchUsers } from "@fastchat/shared/api";
import type { User } from "@fastchat/shared/types/api";
import { useEffect, useRef, useState } from "react";

export type UserSearchStatus = "idle" | "loading" | "error";

// Debounced directory search shared by the new-chat and group pickers.
// Token is part of the reset key so switching accounts never leaves the
// previous account's result list on screen.
export function useUserSearch(params: {
	token: string;
	query: string;
	excludeUserId?: string;
}): { users: User[]; status: UserSearchStatus } {
	const { token, query, excludeUserId } = params;
	const [users, setUsers] = useState<User[]>([]);
	const [status, setStatus] = useState<UserSearchStatus>("idle");
	const seqRef = useRef(0);

	useEffect(() => {
		const seq = ++seqRef.current;
		const trimmed = query.trim();
		if (trimmed.length < 1) {
			setUsers([]);
			setStatus("idle");
			return;
		}
		setStatus("loading");
		const timer = setTimeout(() => {
			void searchUsers(token, trimmed)
				.then((response) => {
					if (seq !== seqRef.current) return;
					const visible =
						excludeUserId === undefined
							? response.users
							: response.users.filter((user) => user.id !== excludeUserId);
					setUsers(visible);
					setStatus("idle");
				})
				.catch(() => {
					if (seq !== seqRef.current) return;
					setUsers([]);
					setStatus("error");
				});
		}, 250);
		return () => clearTimeout(timer);
	}, [token, query, excludeUserId]);

	return { users, status };
}
