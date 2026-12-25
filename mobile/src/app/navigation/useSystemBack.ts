import { useEffect, useRef } from "react";
import { BackHandler } from "react-native";

export type BackAction = () => boolean;

// Single hardware-back dispatcher for the state-machine navigation in App.
// Handlers are consulted in registration order (last registered = topmost
// screen first). Returning true consumes the press; when none consumes it,
// Android default (exit) applies — which is the correct behaviour on the
// root chat list.
const handlers = new Set<BackAction>();

export function registerBackAction(action: BackAction): () => void {
	handlers.add(action);
	return () => {
		handlers.delete(action);
	};
}

export function consumeSystemBack(): boolean {
	const ordered = [...handlers].reverse();
	for (const action of ordered) {
		try {
			if (action()) return true;
		} catch {
			// A throwing handler must not break back navigation.
		}
	}
	return false;
}

export function useSystemBack(enabled: boolean, onBack: () => boolean): void {
	const ref = useRef(onBack);
	ref.current = onBack;
	useEffect(() => {
		if (!enabled) return;
		return registerBackAction(() => ref.current());
	}, [enabled]);
}

export interface MobileBackStack<Panel, Chat> {
	panel: Panel | null;
	addAccountOpen: boolean;
	inviteToken: string | null;
	searchOpen: boolean;
	newChatOpen: boolean;
	recoveryOpen: boolean;
	activeChat: Chat | null;
	setPanel: (next: Panel | null) => void;
	setAddAccountOpen: (next: boolean) => void;
	setInviteToken: (next: string | null) => void;
	setSearchOpen: (next: boolean) => void;
	setNewChatOpen: (next: boolean) => void;
	setRecoveryOpen: (next: boolean) => void;
	setActiveChat: (next: Chat | null) => void;
}

export function useMobileBackStack<Panel, Chat>(
	enabled: boolean,
	stack: MobileBackStack<Panel, Chat>,
): void {
	const ref = useRef(stack);
	ref.current = stack;
	useSystemBack(enabled, () => {
		const s = ref.current;
		if (s.panel !== null) {
			// Panels form a two-level stack: profile is the root panel and
			// every settings subpanel returns to it; back from profile goes
			// back to the chat list.
			s.setPanel(
				s.panel === ("profile" as Panel) ? null : ("profile" as Panel),
			);
			return true;
		}
		if (s.addAccountOpen) {
			s.setAddAccountOpen(false);
			return true;
		}
		if (s.inviteToken !== null) {
			s.setInviteToken(null);
			return true;
		}
		if (s.searchOpen) {
			s.setSearchOpen(false);
			return true;
		}
		if (s.newChatOpen) {
			s.setNewChatOpen(false);
			return true;
		}
		if (s.recoveryOpen) {
			s.setRecoveryOpen(false);
			return true;
		}
		if (s.activeChat !== null && s.activeChat !== undefined) {
			s.setActiveChat(null);
			return true;
		}
		return false;
	});
}

export function installSystemBackHandler(): () => void {
	const subscription = BackHandler.addEventListener("hardwareBackPress", () =>
		consumeSystemBack(),
	);
	return () => subscription.remove();
}
