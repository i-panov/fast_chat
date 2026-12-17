import type {
	NotificationsPort,
	TranslatorPort,
} from "@fastchat/shared/ports/platform";

const hinted = new Set<string>();
let presenter: ((message: string) => void) | null = null;

// The platform runtime may replace the in-app alert presenter (temporary
// notifications surface until a native notifications module is added).
export function setMobileNotificationPresenter(
	present: ((message: string) => void) | null,
): void {
	presenter = present;
}

export function createMobileNotifications(
	translator: TranslatorPort,
	warn: (message: string) => void = (message) => console.warn(message),
): NotificationsPort {
	const show = (message: string) => {
		if (presenter !== null) {
			presenter(message);
			return;
		}
		warn(message);
	};
	return {
		notify(key, options) {
			show(translator.translate(key, options));
		},
		notifyOfflineHistoryOnce(key, message) {
			if (hinted.has(key)) return;
			hinted.add(key);
			show(message);
		},
	};
}
