import type { NotificationsPort } from "@fastchat/shared/ports/platform";
import { webTranslator } from "../i18nBridge.ts";
import { emitNotification, notifyOfflineHistoryOnce } from "../utils/notify.ts";

export { setWebTranslator } from "../i18nBridge.ts";

export const webNotifications: NotificationsPort = {
	notify(key, options) {
		// Notifications stay synchronous and ordered with the outbox action;
		// before i18n registration the raw key is a safe fallback.
		emitNotification(webTranslator.translate(key, options));
	},
	notifyOfflineHistoryOnce(key, message) {
		notifyOfflineHistoryOnce(key, message);
	},
};
