import type { NotificationsPort } from "@fastchat/shared/ports/platform";
import { emitNotification } from "../utils/notify.ts";

type Translator = (key: string, options?: Record<string, unknown>) => string;

let translator: Translator | null = null;

// Registered from main.tsx once i18next is initialised. Keeping the translator
// as a callback (instead of importing i18n here) avoids pre-loading the
// i18next singleton when the platform runtime is imported in tests; hosts
// that import runtime without main.tsx fall back to raw keys.
export function setWebTranslator(next: Translator | null): void {
	translator = next;
}

export const webNotifications: NotificationsPort = {
	notify(key, options) {
		// Notifications stay synchronous and ordered with the outbox action;
		// before i18n registration the raw key is a safe fallback.
		emitNotification(translator === null ? key : translator(key, options));
	},
};
