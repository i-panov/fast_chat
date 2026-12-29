import { act } from "react";
import { Keyboard, Platform, Text } from "react-native";
import { beforeEach, describe, expect, it } from "vitest";
import {
	findByTestId,
	renderScreen,
	textContent,
} from "../../test/renderScreen.tsx";
import { KeyboardScreen } from "./KeyboardScreen.tsx";

type KeyboardEmitter = {
	emit(event: string, payload: unknown): void;
	removeAllListeners(): void;
};

const keyboard = Keyboard as unknown as KeyboardEmitter;
const KEYBOARD_SCREEN = "keyboard-screen";

function isStyleRecord(value: unknown): value is { paddingBottom?: unknown } {
	return (
		value !== null && typeof value === "object" && "paddingBottom" in value
	);
}

function paddingBottomOf(node: { props: Record<string, unknown> }): number {
	const style = node.props.style;
	const entries: unknown[] = Array.isArray(style)
		? (style as unknown[])
		: [style];
	let value = 0;
	for (const entry of entries) {
		if (isStyleRecord(entry) && typeof entry.paddingBottom === "number") {
			value = entry.paddingBottom;
		}
	}
	return value;
}

beforeEach(() => {
	keyboard.removeAllListeners();
});

describe("KeyboardScreen", () => {
	it("pads Android content by the reported IME height and resets on hide", async () => {
		const rendered = await renderScreen(
			<KeyboardScreen>
				<Text>Composer</Text>
			</KeyboardScreen>,
		);
		try {
			const root = findByTestId(rendered.container, KEYBOARD_SCREEN);
			expect(paddingBottomOf(root)).toBe(0);
			expect(textContent(rendered.container)).toContain("Composer");

			await act(async () => {
				keyboard.emit("keyboardDidShow", {
					endCoordinates: { height: 320 },
				});
			});
			expect(
				paddingBottomOf(findByTestId(rendered.container, KEYBOARD_SCREEN)),
			).toBe(320);

			await act(async () => {
				keyboard.emit("keyboardDidHide", {});
			});
			expect(
				paddingBottomOf(findByTestId(rendered.container, KEYBOARD_SCREEN)),
			).toBe(0);
		} finally {
			await rendered.unmount();
		}
	});

	it("uses KeyboardAvoidingView on iOS", async () => {
		const platform = Platform as unknown as { OS: string };
		const originalOS = platform.OS;
		platform.OS = "ios";
		const rendered = await renderScreen(
			<KeyboardScreen>
				<Text>Composer</Text>
			</KeyboardScreen>,
		);
		try {
			expect(findByTestId(rendered.container, KEYBOARD_SCREEN).type).toBe(
				"KeyboardAvoidingView",
			);
		} finally {
			await rendered.unmount();
			platform.OS = originalOS;
		}
	});
});
