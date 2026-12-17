import { describe, expect, it, vi } from "vitest";
import {
	changeTextByTestId,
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

describe("ServerAddressScreen", () => {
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
