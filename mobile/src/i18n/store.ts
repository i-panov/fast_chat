import { useCallback, useSyncExternalStore } from "react";
import {
	type Locale,
	SUPPORTED_LOCALES,
	type TranslateOptions,
	translateFor,
} from "./core.ts";

let locale: Locale = "en";
const listeners = new Set<() => void>();

function isLocale(value: string): value is Locale {
	return (SUPPORTED_LOCALES as readonly string[]).includes(value);
}

export function getLocale(): Locale {
	return locale;
}

export function setLocale(next: Locale): void {
	if (!isLocale(next) || next === locale) return;
	locale = next;
	for (const listener of listeners) listener();
}

export function subscribeLocale(listener: () => void): () => void {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}

export function translate(key: string, options?: TranslateOptions): string {
	return translateFor(locale, key, options);
}

export function useI18n() {
	const current = useSyncExternalStore(subscribeLocale, getLocale, getLocale);
	const t = useCallback(
		(key: string, options?: TranslateOptions) =>
			translateFor(current, key, options),
		[current],
	);
	return { locale: current, t, setLocale };
}
