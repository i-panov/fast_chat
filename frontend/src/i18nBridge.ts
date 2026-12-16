import type { TranslatorPort } from "@fastchat/shared/ports/platform";

type Translator = (key: string, options?: Record<string, unknown>) => string;

let translator: Translator | null = null;
let localeProvider: (() => string) | null = null;

// Registration lives in a dependency-free module so i18n.ts can register its
// translator without importing the platform layer (which would close a module
// cycle through db/repositories). Platform consumers read it via this bridge.
export function setWebTranslator(next: Translator | null): void {
	translator = next;
}

export function setWebLocaleProvider(next: (() => string) | null): void {
	localeProvider = next;
}

export const webTranslator: TranslatorPort = {
	translate(key, options) {
		return translator === null ? key : translator(key, options);
	},
	currentLocale() {
		return localeProvider === null ? "en" : localeProvider();
	},
};
