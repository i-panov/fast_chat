import { act, useState } from "react";
import { Alert, Pressable, Text } from "react-native";
import { describe, expect, it, vi } from "vitest";
import type { ChatMessage } from "../../../../app/hooks/useLiveData.ts";
import { pressByTestId, renderScreen } from "../../../../test/renderScreen.tsx";
import { useMessageSelection } from "../hooks/useMessageSelection.ts";

const messages = [
	{
		id: "m1",
		fromId: "u1",
		text: "one",
		createdAt: "2026-01-01T00:00:00Z",
		status: "sent",
	},
	{
		id: "m2",
		fromId: "u2",
		text: "two",
		createdAt: "2026-01-01T00:00:01Z",
		status: "sent",
	},
] as unknown as ChatMessage[];

function Harness({
	onDelete,
	onError,
}: {
	onDelete: (id: string) => Promise<void>;
	onError: (message: string) => void;
}) {
	const selection = useMessageSelection({
		chatId: "c1",
		userId: "u1",
		onDelete,
		onError,
	});
	const [status, setStatus] = useState("idle");
	return (
		<>
			<Text testID="status">{`${status}:${selection.selectedIds.size}`}</Text>
			<Pressable testID="start" onPress={() => selection.startSelection()}>
				<Text>start</Text>
			</Pressable>
			<Pressable
				testID="toggle-1"
				onPress={() => selection.toggle(messages[0])}
			>
				<Text>t1</Text>
			</Pressable>
			<Pressable
				testID="toggle-2"
				onPress={() => selection.toggle(messages[1])}
			>
				<Text>t2</Text>
			</Pressable>
			<Pressable testID="confirm" onPress={() => selection.confirmDelete()}>
				<Text>confirm</Text>
			</Pressable>
			<Pressable
				testID="mark"
				onPress={() => setStatus(selection.selectionMode ? "select" : "idle")}
			>
				<Text>mark</Text>
			</Pressable>
		</>
	);
}

describe("useMessageSelection", () => {
	it("toggles own messages and deletes selected through Alert confirm", async () => {
		const onDelete = vi.fn(async () => undefined);
		const alertSpy = vi
			.spyOn(Alert, "alert")
			.mockImplementation((_title, _message, buttons) => {
				const destructive = buttons?.find((b) => b.style === "destructive");
				destructive?.onPress?.();
			});
		const rendered = await renderScreen(
			<Harness onDelete={onDelete} onError={vi.fn()} />,
		);
		try {
			await pressByTestId(rendered.container, "start");
			await pressByTestId(rendered.container, "toggle-1");
			await pressByTestId(rendered.container, "toggle-2");
			await pressByTestId(rendered.container, "confirm");
			await act(async () => {
				await Promise.resolve();
			});
			expect(onDelete).toHaveBeenCalledTimes(1);
			expect(onDelete).toHaveBeenCalledWith("m1");
			await pressByTestId(rendered.container, "mark");
		} finally {
			alertSpy.mockRestore();
			await rendered.unmount();
		}
	});
});
