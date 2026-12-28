import { configureShared, resetShared } from "@fastchat/shared/runtime";
import { act, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatMessage } from "../../app/hooks/useLiveData.ts";
import {
	findAllByTestId,
	findByTestId,
	pressByTestId,
	renderScreen,
} from "../../test/renderScreen.tsx";
import { ChatMessageList } from "./ChatMessageList.tsx";

const mocks = vi.hoisted(() => ({
	scrollToOffset: vi.fn(),
}));

vi.mock("react-native", async (importOriginal) => {
	const actual = await importOriginal<Record<string, unknown>>();
	const React = await import("react");
	const MockFlatList = React.forwardRef(function MockFlatList(
		props: {
			testID?: string;
			data?: unknown[];
			keyExtractor?: (item: unknown, index: number) => string;
			renderItem?: (info: { item: unknown; index: number }) => ReactNode;
			onScroll?: (event: unknown) => void;
		},
		ref: React.Ref<{ scrollToOffset: (opts: unknown) => void }>,
	) {
		React.useImperativeHandle(ref, () => ({
			scrollToOffset: (opts) => {
				mocks.scrollToOffset(opts);
			},
		}));
		const data = props.data ?? [];
		return React.createElement(
			"FlatList",
			{ testID: props.testID, onScroll: props.onScroll },
			data.map((item, index) =>
				React.createElement(
					React.Fragment,
					{
						key: props.keyExtractor?.(item, index) ?? String(index),
					},
					props.renderItem?.({ item, index }),
				),
			),
		);
	});
	return { ...actual, FlatList: MockFlatList };
});

vi.mock("./MessageBubble.tsx", () => ({
	MessageBubble: () => null,
}));

function message(id: string, createdAt: string): ChatMessage {
	return {
		id,
		chatId: "c1",
		fromId: "u1",
		fromNick: "alice",
		text: id,
		createdAt,
		status: "sent",
	};
}

const SCROLL_TO_LATEST = "chat-scroll-to-latest";

describe("ChatMessageList", () => {
	beforeEach(() => {
		mocks.scrollToOffset.mockClear();
		configureShared({
			translator: {
				translate: (key) =>
					key === "date.today"
						? "Today"
						: key === "date.yesterday"
							? "Yesterday"
							: key,
				currentLocale: () => "en",
			},
		});
	});

	afterEach(() => {
		resetShared();
	});

	it("renders date separators and scrolls to the latest message", async () => {
		const day1 = message("m1", "2024-03-01T12:00:00.000Z");
		const day2 = message("m2", "2024-03-02T12:00:00.000Z");
		const rendered = await renderScreen(
			<ChatMessageList
				chatId="c1"
				messages={[day1, day2]}
				loading={false}
				hasMore={false}
				loadingOlder={false}
				loadOlder={async () => undefined}
				selectedId={null}
				pinnedIds={new Set()}
				token="tok"
				userId="u1"
				onSelect={() => undefined}
				onToggleReaction={() => undefined}
				onOpenThread={() => undefined}
			/>,
		);
		try {
			expect(
				findAllByTestId(rendered.container, "chat-date-separator"),
			).toHaveLength(2);
			expect(
				findAllByTestId(rendered.container, SCROLL_TO_LATEST),
			).toHaveLength(0);

			const list = findByTestId(rendered.container, "chat-message-list");
			await act(async () => {
				(list.props.onScroll as (event: unknown) => void)({
					nativeEvent: { contentOffset: { y: 200 } },
				});
			});
			expect(
				findAllByTestId(rendered.container, SCROLL_TO_LATEST),
			).toHaveLength(1);

			await pressByTestId(rendered.container, SCROLL_TO_LATEST);
			expect(mocks.scrollToOffset).toHaveBeenCalledWith({
				offset: 0,
				animated: true,
			});
			expect(
				findAllByTestId(rendered.container, SCROLL_TO_LATEST),
			).toHaveLength(0);
		} finally {
			await rendered.unmount();
		}
	});
});
