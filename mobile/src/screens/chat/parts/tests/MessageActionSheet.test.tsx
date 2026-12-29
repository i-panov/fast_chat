import { AccessibilityInfo } from "react-native";
import { describe, expect, it, vi } from "vitest";
import type { ChatMessage } from "../../../../app/hooks/useLiveData.ts";
import {
	findAllByText,
	findByTestId,
	pressByTestId,
	renderScreen,
	textContent,
} from "../../../../test/renderScreen.tsx";
import { MessageActionSheet } from "../../MessageActionSheet.tsx";

const message = {
	id: "m1",
	chatId: "c1",
	fromId: "u1",
	fromNick: "alice",
	text: "hello",
	createdAt: "2026-01-01T00:00:00Z",
	status: "sent",
	encrypted: true,
} as unknown as ChatMessage;

function baseProps() {
	return {
		message,
		own: false,
		pinned: false,
		onReply: vi.fn(),
		onEdit: vi.fn(),
		onDelete: vi.fn(),
		onPin: vi.fn(),
		onForward: vi.fn(),
		onRetry: vi.fn(),
		onCancel: vi.fn(),
		onReact: vi.fn(),
		onClose: vi.fn(),
	};
}

async function pressLabel(container: unknown, label: string) {
	const nodes = findAllByText(container, label);
	let current = nodes[0]?.parent ?? null;
	while (current !== null) {
		const onPress = current.props.onPress;
		if (typeof onPress === "function") {
			(onPress as () => void)();
			return;
		}
		current = current.parent;
	}
	throw new Error(`No pressable for ${label}`);
}

describe("MessageActionSheet actions", () => {
	it("shows copy, block and select only when enabled", async () => {
		const props = baseProps();
		const onCopy = vi.fn();
		const onBlock = vi.fn();
		const onSelect = vi.fn();
		const rendered = await renderScreen(
			<MessageActionSheet
				{...props}
				canCopy
				canBlock
				canSelect
				onCopy={onCopy}
				onBlock={onBlock}
				onSelect={onSelect}
			/>,
		);
		try {
			expect(findAllByText(rendered.container, "Copy").length).toBeGreaterThan(
				0,
			);
			await pressLabel(rendered.container, "Copy");
			expect(onCopy).toHaveBeenCalledTimes(1);
			await pressLabel(rendered.container, "Block user");
			expect(onBlock).toHaveBeenCalledTimes(1);
			await pressLabel(rendered.container, "Select");
			expect(onSelect).toHaveBeenCalledTimes(1);
		} finally {
			await rendered.unmount();
		}
	});

	it("hides edit and delete when the server forbids them", async () => {
		const props = { ...baseProps(), own: true };
		const rendered = await renderScreen(
			<MessageActionSheet {...props} canEdit={false} canDelete={false} />,
		);
		try {
			const content = textContent(rendered.container);
			expect(content).not.toContain("Edit");
			expect(content).not.toContain("Delete");
		} finally {
			await rendered.unmount();
		}
	});

	it("hides copy, block and select by default", async () => {
		const rendered = await renderScreen(
			<MessageActionSheet {...baseProps()} />,
		);
		try {
			const content = textContent(rendered.container);
			expect(content).not.toContain("Copy");
			expect(content).not.toContain("Block user");
			expect(content).not.toContain("Select");
		} finally {
			await rendered.unmount();
		}
	});

	it("exposes attachment actions only when provided", async () => {
		const props = baseProps();
		const onOpenFile = vi.fn();
		const onSaveFileOffline = vi.fn();
		const onShareFile = vi.fn();
		const rendered = await renderScreen(
			<MessageActionSheet
				{...props}
				canOpenFile
				canSaveFileOffline
				canShareFile
				onOpenFile={onOpenFile}
				onSaveFileOffline={onSaveFileOffline}
				onShareFile={onShareFile}
			/>,
		);
		try {
			await pressByTestId(rendered.container, "message-action-file-open");
			expect(onOpenFile).toHaveBeenCalledTimes(1);
			await pressByTestId(rendered.container, "message-action-file-save");
			expect(onSaveFileOffline).toHaveBeenCalledTimes(1);
			await pressByTestId(rendered.container, "message-action-file-share");
			expect(onShareFile).toHaveBeenCalledTimes(1);
		} finally {
			await rendered.unmount();
		}
	});

	it("renders a modal bottom sheet with accessible actions and respects reduced motion", async () => {
		const motionSpy = vi
			.spyOn(AccessibilityInfo, "isReduceMotionEnabled")
			.mockResolvedValue(true);
		const props = baseProps();
		const rendered = await renderScreen(
			<MessageActionSheet {...props} canCopy onCopy={vi.fn()} />,
		);
		try {
			const modal = findByTestId(
				rendered.container,
				"message-action-sheet-modal",
			);
			expect(modal.props.animationType).toBe("none");
			expect(
				findByTestId(rendered.container, "message-action-sheet"),
			).toBeDefined();
			const copy = findByTestId(rendered.container, "message-action-copy");
			expect(copy.props.accessibilityRole).toBe("button");
			expect(copy.props.accessibilityLabel).toBe("Copy");
			await pressByTestId(rendered.container, "message-action-close");
			expect(props.onClose).toHaveBeenCalledTimes(1);
		} finally {
			motionSpy.mockRestore();
			await rendered.unmount();
		}
	});
});
