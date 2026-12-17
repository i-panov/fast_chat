import type { Locale } from "./core.ts";
import { setLocale } from "./store.ts";

const LOCALE_KEY = "fastchat.locale";

export interface LocaleStore {
	getItem(key: string): Promise<string | null>;
	setItem(key: string, value: string): Promise<void>;
}

export async function loadLocalePreference(store: LocaleStore): Promise<void> {
	try {
		const stored = await store.getItem(LOCALE_KEY);
		if (stored === "ru" || stored === "en") setLocale(stored);
	} catch {
		// Keep the default locale if secure storage is unavailable.
	}
}

export async function persistLocalePreference(
	locale: Locale,
	store: LocaleStore,
): Promise<void> {
	try {
		await store.setItem(LOCALE_KEY, locale);
	} catch {
		// The choice still applies for the current process.
	}
}
