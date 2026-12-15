export interface EventsPort {
	/** Stable per-context id used to ignore this context's own broadcasts. */
	readonly tabId: string;
	/** Deliver an event to listeners in this context. */
	emit(name: string, detail?: unknown): void;
	on(name: string, listener: (detail: unknown) => void): () => void;
	/** Deliver an event to other tabs/contexts of the same app. */
	broadcast(name: string, detail?: unknown): void;
	onBroadcast(name: string, listener: (detail: unknown) => void): () => void;
}
