import {
	type CallStore,
	createCallStore,
} from "@fastchat/shared/calls/callStore";
import { useSyncExternalStore } from "react";

export { createCallStore };

// useCallState subscribes a component to the state of the call.
export function useCallState<TState>(store: CallStore<TState>): TState {
	return useSyncExternalStore(
		(listener) => store.subscribe(listener),
		() => store.getSnapshot(),
		() => store.getSnapshot(),
	);
}
