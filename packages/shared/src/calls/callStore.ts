type Listener = () => void;

export interface CallStoreSource<TState> {
	state(): TState;
	subscribe(listener: Listener): () => void;
}

export interface CallStore<TState> {
	subscribe(listener: Listener): () => void;
	getSnapshot(): TState;
	dispose(): void;
}

// createCallStore keeps the state of the call and notifies subscribers when
// it changes. The manager remains the owner of the connection.
export function createCallStore<TState>(
	manager: CallStoreSource<TState>,
): CallStore<TState> {
	const listeners = new Set<Listener>();
	let snapshot: TState = manager.state();
	const unsubscribe = manager.subscribe(() => {
		snapshot = manager.state();
		for (const listener of listeners) listener();
	});
	return {
		subscribe(listener: Listener) {
			listeners.add(listener);
			return () => {
				listeners.delete(listener);
			};
		},
		getSnapshot() {
			return snapshot;
		},
		dispose() {
			unsubscribe();
			listeners.clear();
		},
	};
}
