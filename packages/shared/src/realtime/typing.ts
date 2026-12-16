import { sendTyping } from "../api/index.ts";
import type { TypingPayload } from "../types/api.ts";
import { shouldSendTyping, TYPING_TIMEOUT_MS } from "./typingPolicy.ts";

// TypingController owns the throttled outbound typing state and the
// auto-expiring inbound list per chat. The React hook only mirrors updates.
export class TypingController {
	private users: Record<string, TypingPayload[]> = {};
	private timers: Record<string, ReturnType<typeof setTimeout>> = {};
	private lastSent: Record<string, number> = {};
	private token: string | undefined;
	private readonly onChange: (users: Record<string, TypingPayload[]>) => void;

	constructor(
		token: string | undefined,
		onChange: (users: Record<string, TypingPayload[]>) => void,
	) {
		this.token = token;
		this.onChange = onChange;
	}

	setToken(token: string | undefined): void {
		this.token = token;
	}

	handleTyping(chatId: string, active: boolean): void {
		if (!this.token) return;
		if (active) {
			const now = Date.now();
			if (!shouldSendTyping(active, now, this.lastSent[chatId])) return;
			this.lastSent[chatId] = now;
		}
		sendTyping(this.token, chatId, active).catch(() => {
			/* ignore */
		});
	}

	clearTyping(chatId: string, userId: string): void {
		const key = `${chatId}:${userId}`;
		const timer = this.timers[key];
		if (timer !== undefined) {
			clearTimeout(timer);
			delete this.timers[key];
		}
		const list = (this.users[chatId] ?? []).filter((t) => t.userId !== userId);
		if (list.length === 0) {
			if (chatId in this.users) {
				const { [chatId]: _, ...rest } = this.users;
				this.users = rest;
			}
		} else {
			this.users = { ...this.users, [chatId]: list };
		}
		this.onChange(this.users);
	}

	addTypingUser(payload: TypingPayload): void {
		const list = this.users[payload.chatId] ?? [];
		if (!list.some((t) => t.userId === payload.userId)) {
			this.users = { ...this.users, [payload.chatId]: [...list, payload] };
			this.onChange(this.users);
		}
		this.setTypingTimeout(payload.chatId, payload.userId);
	}

	dispose(): void {
		for (const timer of Object.values(this.timers)) {
			clearTimeout(timer);
		}
		this.timers = {};
	}

	private setTypingTimeout(chatId: string, userId: string): void {
		const key = `${chatId}:${userId}`;
		const existing = this.timers[key];
		if (existing !== undefined) clearTimeout(existing);
		this.timers[key] = setTimeout(() => {
			delete this.timers[key];
			this.clearTyping(chatId, userId);
		}, TYPING_TIMEOUT_MS);
	}
}
