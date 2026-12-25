import type { Chat } from "@fastchat/shared/types/api";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { MobilePlatform } from "../../../platform/runtime.ts";
import { renderScreen } from "../../../test/renderScreen.tsx";
import { clearChatsCache, useChats } from "../useLiveData.ts";

vi.mock("@fastchat/shared/e2ee/localLock", async (importOriginal) => {
	const actual =
		await importOriginal<typeof import("@fastchat/shared/e2ee/localLock")>();
	return { ...actual, onLocalLockChanged: () => () => undefined };
});

function chat(id: string): Chat {
	return {
		id,
		type: "group",
		name: id,
		ownerId: "alice:test",
		members: [],
		createdAt: "2026-01-01T00:00:00.000Z",
	};
}

function fakePlatform(
	initialActiveKey: string | null,
	byAccount: Record<string, Chat[]>,
) {
	let activeKey = initialActiveKey;
	const listeners = new Set<() => void>();
	const calls: string[] = [];
	const notify = () => {
		for (const listener of listeners) listener();
	};
	const storage = {
		getActiveAccountKey: () => activeKey,
		setActiveAccountKey: (key: string | null) => {
			if (activeKey === key) return;
			activeKey = key;
			calls.push(`set:${key ?? "null"}`);
			notify();
		},
		chats: {
			getAll: vi.fn(async () => {
				calls.push(`get:${activeKey ?? "null"}`);
				return byAccount[activeKey ?? ""] ?? [];
			}),
		},
	};
	const platform = {
		storage,
		subscribeChanges: (listener: () => void) => {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
	} as unknown as MobilePlatform;
	return { platform, calls, notify };
}

function Probe({
	platform,
	accountKey,
	onRender,
}: {
	platform: MobilePlatform;
	accountKey: string;
	onRender: (state: { ids: string[]; loading: boolean }) => void;
}) {
	const { chats, loading } = useChats(platform, accountKey);
	onRender({ ids: chats.map((item) => item.id), loading });
	return null;
}

beforeEach(() => {
	clearChatsCache();
});

describe("useChats offline-first", () => {
	it("sets the account DB key before reading local chats and never flashes empty", async () => {
		const fake = fakePlatform(null, { "alice:test": [chat("c1")] });
		const renders: Array<{ ids: string[]; loading: boolean }> = [];
		const rendered = await renderScreen(
			<Probe
				platform={fake.platform}
				accountKey="alice:test"
				onRender={(state) => renders.push(state)}
			/>,
		);
		try {
			await Promise.resolve();
			await Promise.resolve();
			expect(fake.calls.slice(0, 2)).toEqual([
				"set:alice:test",
				"get:alice:test",
			]);
			expect(
				renders.some((state) => !state.loading && state.ids.length === 0),
			).toBe(false);
			expect(renders.at(-1)).toEqual({ ids: ["c1"], loading: false });
		} finally {
			await rendered.unmount();
		}
	});

	it("renders the cached list immediately on remount", async () => {
		const fake = fakePlatform("alice:test", { "alice:test": [chat("c1")] });
		const first = await renderScreen(
			<Probe
				platform={fake.platform}
				accountKey="alice:test"
				onRender={() => {}}
			/>,
		);
		await Promise.resolve();
		await first.unmount();

		const firstRender: Array<{ ids: string[]; loading: boolean }> = [];
		const second = await renderScreen(
			<Probe
				platform={fake.platform}
				accountKey="alice:test"
				onRender={(state) => firstRender.push(state)}
			/>,
		);
		try {
			expect(firstRender[0]).toEqual({ ids: ["c1"], loading: false });
		} finally {
			await second.unmount();
		}
	});
});
