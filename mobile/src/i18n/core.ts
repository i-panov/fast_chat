import sharedEn from "./shared-en.json";
import sharedRu from "./shared-ru.json";
import uiRu from "./ui-ru.json";

export type Locale = "en" | "ru";
export type TranslateOptions = Record<string, unknown>;

export const SUPPORTED_LOCALES: readonly Locale[] = ["en", "ru"];

const EN: Record<string, string> = {
	...(sharedEn as Record<string, string>),
};
const RU: Record<string, string> = {
	...(sharedRu as Record<string, string>),
	...(uiRu as Record<string, string>),
};

export function interpolate(
	template: string,
	options?: TranslateOptions,
): string {
	if (options === undefined) return template;
	return template.replace(/\{\{(\w+)\}\}/g, (_, name: string) => {
		const value = options[name];
		return typeof value === "string" ||
			typeof value === "number" ||
			typeof value === "boolean"
			? String(value)
			: "";
	});
}

export function translateFor(
	locale: Locale,
	key: string,
	options?: TranslateOptions,
): string {
	const template =
		locale === "ru" ? (RU[key] ?? EN[key] ?? key) : (EN[key] ?? key);
	return interpolate(template, options);
}
