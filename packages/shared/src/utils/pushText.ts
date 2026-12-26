// PushLanguage is the language of a call notification. The service worker
// has no i18n bundle, so the two shipped strings are chosen here.
export type PushLanguage = "en" | "ru";

// pushLanguage resolves the language stored by the app, falling back to the
// device language. An unknown value is English, the default locale.
export function pushLanguage(
	stored: string | null | undefined,
	device: string | null | undefined,
): PushLanguage {
	const raw = stored ?? device ?? "";
	return raw.toLowerCase().startsWith("ru") ? "ru" : "en";
}

// callPushTitle names a call notification. A caller the server could not
// resolve has no name: never put a raw identifier in a notification title.
export function callPushTitle(
	title: string,
	callKind: "direct" | "group" | undefined,
	language: PushLanguage,
): string {
	if (callKind === undefined || title !== "") return title;

	return language === "ru" ? "Неизвестный" : "Unknown";
}

// callPushBody localizes the body of a call notification. A group call keeps
// the chat name, so several groups do not look the same.
export function callPushBody(
	callKind: "direct" | "group" | undefined,
	chatName: string | undefined,
	language: PushLanguage,
): string {
	if (callKind === undefined) return "";

	if (callKind === "group") {
		if (chatName === undefined || chatName === "") {
			return language === "ru" ? "Групповой звонок" : "Group call";
		}

		return language === "ru"
			? `Групповой звонок в «${chatName}»`
			: `Group call in "${chatName}"`;
	}

	return language === "ru" ? "Входящий звонок" : "Incoming call";
}

// pushTitleWithAlias replaces the sender nickname in a notification title with
// the recipient's private alias when one exists. Titles carrying a chat or
// channel name (not the sender) are left untouched.
export function pushTitleWithAlias(
	title: string,
	fromId: string | undefined,
	fromNick: string | undefined,
	aliases: Record<string, string>,
): string {
	if (fromId === undefined || fromId === "") return title;
	if (fromNick === undefined || fromNick === "" || title !== fromNick) {
		return title;
	}
	const alias = aliases[fromId]?.trim();
	return alias !== undefined && alias !== "" ? alias : title;
}
