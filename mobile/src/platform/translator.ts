import type { TranslatorPort } from "@fastchat/shared/ports/platform";
import { interpolate, type Locale, translateFor } from "../i18n/core.ts";
import { getLocale } from "../i18n/store.ts";

export function createMobileTranslator(
	localeOverride?: string,
	messages: Record<string, string> = {},
): TranslatorPort {
	const fixedLocale: Locale | undefined =
		localeOverride === "ru" || localeOverride === "en"
			? localeOverride
			: undefined;
	const translateKey = (
		key: string,
		options?: Record<string, unknown>,
	): string => {
		if (messages[key] !== undefined) {
			return interpolate(messages[key], options);
		}
		return translateFor(fixedLocale ?? getLocale(), key, options);
	};
	return {
		translate: translateKey,
		currentLocale() {
			return fixedLocale ?? getLocale();
		},
	};
}
