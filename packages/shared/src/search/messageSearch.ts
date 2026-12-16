import { searchChannels, searchUsers } from "../api/index.ts";
import type { ChannelSearchResult, User } from "../types/api.ts";

const SEARCH_DEBOUNCE_MS = 300;

export interface MessageSearchResults {
	users: User[];
	channels: ChannelSearchResult[];
	showResults: boolean;
}

export interface MessageSearchHandlers {
	onResults(results: MessageSearchResults): void;
}

// MessageSearchController debounces user/channel lookups and drops stale
// responses so a slow query cannot overwrite a newer one.
export class MessageSearchController {
	private timer: ReturnType<typeof setTimeout> | null = null;
	private seq = 0;

	change(
		token: string | undefined,
		value: string,
		handlers: MessageSearchHandlers,
	): void {
		if (!value.trim()) {
			this.seq += 1;
			this.cancelTimer();
			handlers.onResults({ users: [], channels: [], showResults: false });
			return;
		}

		this.cancelTimer();
		const seq = ++this.seq;
		const debouncedSearch = async () => {
			if (!token) return;
			const [usersResult, channelsResult] = await Promise.allSettled([
				searchUsers(token, value),
				searchChannels(token, value),
			]);
			if (this.seq !== seq) return;
			if (usersResult.status === "rejected") {
				if (channelsResult.status === "rejected") {
					handlers.onResults({ users: [], channels: [], showResults: false });
					return;
				}
				handlers.onResults({
					users: [],
					channels: channelsResult.value.channels,
					showResults: true,
				});
				return;
			}
			handlers.onResults({
				users: usersResult.value.users,
				channels:
					channelsResult.status === "fulfilled"
						? channelsResult.value.channels
						: [],
				showResults: true,
			});
		};

		this.timer = setTimeout(() => {
			void debouncedSearch();
		}, SEARCH_DEBOUNCE_MS);
	}

	reset(): void {
		this.seq += 1;
		this.cancelTimer();
	}

	dispose(): void {
		this.reset();
	}

	private cancelTimer(): void {
		if (this.timer !== null) {
			clearTimeout(this.timer);
			this.timer = null;
		}
	}
}
