import type { GroupCall, GroupCallKeyEvent } from "@fastchat/shared/types/api";

export interface GroupCallEventListener {
	onKey?: (payload: GroupCallKeyEvent) => void | Promise<void>;
	onUpdated?: (call: GroupCall, event: string) => void | Promise<void>;
}

// GroupCallBus connects the account-wide SSE stream with the group-call hook
// of the open chat. The SSE processor lives in useMobileClient while the call
// session belongs to ChatScreen, so the two talk through this small emitter.
export class GroupCallBus {
	private readonly listeners = new Set<GroupCallEventListener>();

	subscribe(listener: GroupCallEventListener): () => void {
		this.listeners.add(listener);
		return () => {
			this.listeners.delete(listener);
		};
	}

	emitKey(payload: GroupCallKeyEvent): void {
		for (const listener of [...this.listeners]) {
			void listener.onKey?.(payload);
		}
	}

	emitUpdated(call: GroupCall, event: string): void {
		for (const listener of [...this.listeners]) {
			void listener.onUpdated?.(call, event);
		}
	}
}
