import { configureShared, resetShared } from "@fastchat/shared/runtime";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	pressByTestId,
	renderScreen,
	textContent,
} from "../../test/renderScreen.tsx";
import { AdminAudit } from "./AdminAudit.tsx";

vi.mock("react-native", async (importOriginal) => {
	const actual = await importOriginal<Record<string, unknown>>();
	return { ...actual, FlatList: actual.TestFlatList };
});

const mocks = vi.hoisted(() => ({
	adminListAudit: vi.fn(async () => ({
		entries: [
			{
				id: "a1",
				actorId: "admin:test",
				action: "user.ban",
				targetType: "user",
				targetId: "bob:test",
				detail: "spam",
				createdAt: "2026-12-28T10:00:00Z",
			},
		],
	})),
}));

vi.mock("@fastchat/shared/api", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@fastchat/shared/api")>();
	return { ...actual, adminListAudit: mocks.adminListAudit };
});

async function flush(): Promise<void> {
	await act(async () => {
		await new Promise((resolve) => setTimeout(resolve, 0));
	});
}

beforeEach(() => {
	vi.clearAllMocks();
	configureShared({
		translator: {
			translate: (key: string) => key,
			currentLocale: () => "en",
		},
	});
});

afterEach(() => {
	resetShared();
});

describe("AdminAudit", () => {
	it("renders actor/target/time fields and refreshes", async () => {
		const rendered = await renderScreen(<AdminAudit token="tok" />);
		try {
			await flush();
			const content = textContent(rendered.container);
			expect(content).toContain("Administrator: admin:test");
			expect(content).toContain("Target: user:bob:test (spam)");
			expect(content).toContain("When:");
			expect(mocks.adminListAudit).toHaveBeenCalledTimes(1);
			await pressByTestId(rendered.container, "admin-audit-refresh");
			await flush();
			expect(mocks.adminListAudit).toHaveBeenCalledTimes(2);
		} finally {
			await rendered.unmount();
		}
	});
});
