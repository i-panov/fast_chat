import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import {
	type LocaleStore,
	loadLocalePreference,
	persistLocalePreference,
} from "./persistence.ts";
import sharedEn from "./shared-en.json";
import sharedRu from "./shared-ru.json";
import { getLocale, setLocale, subscribeLocale, translate } from "./store.ts";
import uiRu from "./ui-ru.json";

function sourceFiles(dir: string): string[] {
	const out: string[] = [];
	for (const entry of readdirSync(dir)) {
		if (entry === "node_modules" || entry.startsWith(".")) continue;
		const path = join(dir, entry);
		if (statSync(path).isDirectory()) {
			out.push(...sourceFiles(path));
		} else if (
			(path.endsWith(".ts") || path.endsWith(".tsx")) &&
			!path.endsWith(".test.ts")
		) {
			out.push(path);
		}
	}
	return out;
}

describe("mobile localization", () => {
	beforeEach(() => {
		setLocale("en");
	});

	it("has Russian translations for every key used by mobile sources", () => {
		const ru: Record<string, string> = {
			...(sharedRu as Record<string, string>),
			...(uiRu as Record<string, string>),
		};
		const en = sharedEn as Record<string, string>;
		const keys = new Set<string>();
		const root = join(process.cwd(), "src");
		for (const file of sourceFiles(root)) {
			const content = readFileSync(file, "utf8");
			for (const match of content.matchAll(
				/\b(?:t|translate)\(\s*"([^"]+)"/g,
			)) {
				const key = match[1];
				if (key !== undefined) keys.add(key);
			}
		}
		const missing = [...keys].filter(
			(key) => ru[key] === undefined && en[key] === undefined,
		);
		expect(missing).toEqual([]);
	});

	it("switches locale reactively and translates both core and UI keys", () => {
		let notifications = 0;
		const unsubscribe = subscribeLocale(() => {
			notifications += 1;
		});
		setLocale("ru");
		expect(getLocale()).toBe("ru");
		expect(translate("chat.newChat")).toBe("Новый чат");
		expect(translate("Language")).toBe("Язык");
		expect(translate("{{count}} subscribers", { count: 3 })).toBe(
			"Подписчиков: 3",
		);
		setLocale("en");
		expect(translate("chat.newChat")).toBe("New chat");
		expect(notifications).toBe(2);
		unsubscribe();
	});

	it("persists and restores the locale through the secure store port", async () => {
		const data = new Map<string, string>();
		const store: LocaleStore = {
			async getItem(key) {
				return data.get(key) ?? null;
			},
			async setItem(key, value) {
				data.set(key, value);
			},
		};
		await persistLocalePreference("ru", store);
		expect(data.get("fastchat.locale")).toBe("ru");
		setLocale("en");
		await loadLocalePreference(store);
		expect(getLocale()).toBe("ru");
	});
});
