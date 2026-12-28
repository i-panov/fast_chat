import { beforeEach, describe, expect, it, vi } from "vitest";
import { setLocale } from "../i18n/store.ts";
import {
	changeTextByTestId,
	findAllByTestId,
	findAllByText,
	pressByTestId,
	renderScreen,
} from "../test/renderScreen.tsx";
import { ServerAddressScreen } from "./ServerAddressScreen.tsx";

function memoryStore() {
	const memory = new Map<string, string>();
	return {
		async getItem(key: string) {
			return memory.get(key) ?? null;
		},
		async setItem(key: string, value: string) {
			memory.set(key, value);
		},
		async deleteItem(key: string) {
			memory.delete(key);
		},
	};
}

beforeEach(() => {
	setLocale("en");
});

describe("ServerAddressScreen", () => {
	it("switches language before a server is configured", async () => {
		const rendered = await renderScreen(
			<ServerAddressScreen
				store={memoryStore()}
				onSaved={vi.fn()}
				verify={async () => true}
			/>,
		);
		try {
			await pressByTestId(rendered.container, "auth-language");
			await pressByTestId(rendered.container, "settings-action-language-ru");
			expect(
				findAllByText(rendered.container, "Адрес сервера").length,
			).toBeGreaterThan(0);
			expect(findAllByTestId(rendered.container, "auth-language").length).toBe(
				1,
			);
		} finally {
			setLocale("en");
			await rendered.unmount();
		}
	});

	it("saves a reachable server address", async () => {
		const onSaved = vi.fn();
		const rendered = await renderScreen(
			<ServerAddressScreen
				store={memoryStore()}
				onSaved={onSaved}
				verify={async () => true}
			/>,
		);
		try {
			await changeTextByTestId(
				rendered.container,
				"server-address",
				"https://chat.example.com/",
			);
			await pressByTestId(rendered.container, "server-address-save");
			expect(onSaved).toHaveBeenCalledWith("https://chat.example.com");
		} finally {
			await rendered.unmount();
		}
	});

	it("rejects an unreachable server", async () => {
		const onSaved = vi.fn();
		const rendered = await renderScreen(
			<ServerAddressScreen
				store={memoryStore()}
				onSaved={onSaved}
				verify={async () => false}
			/>,
		);
		try {
			await changeTextByTestId(
				rendered.container,
				"server-address",
				"https://down.example.com",
			);
			await pressByTestId(rendered.container, "server-address-save");
			expect(onSaved).not.toHaveBeenCalled();
			expect(
				findAllByText(rendered.container, "Could not reach server").length,
			).toBeGreaterThan(0);
		} finally {
			await rendered.unmount();
		}
	});
});
