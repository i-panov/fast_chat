import { act } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
	findAllByTestId,
	findAllByText,
	pressByTestId,
	renderScreen,
} from "../../test/renderScreen.tsx";
import { AdminUsers } from "./AdminUsers.tsx";

vi.mock("react-native", async (importOriginal) => {
	const actual = await importOriginal<Record<string, unknown>>();
	return { ...actual, FlatList: actual.TestFlatList };
});

const users = [
	{
		id: "u1",
		username: "ada",
		email: "ada@example.com",
		displayName: "Ada",
		isBot: false,
		isAdmin: false,
		banned: false,
		online: true,
	},
	{
		id: "u2",
		username: "bob",
		email: "bob@example.com",
		displayName: "Bob",
		isBot: false,
		isAdmin: false,
		banned: false,
		online: false,
	},
	{
		id: "u3",
		username: "cara",
		email: "cara@example.com",
		displayName: "Cara",
		isBot: false,
		isAdmin: false,
		banned: false,
		online: false,
	},
];

const USERS_MORE = "admin-users-more";

const mocks = vi.hoisted(() => ({
	adminListUsers: vi.fn(),
	adminPatchUser: vi.fn(async () => ({ status: "ok" })),
}));

vi.mock("@fastchat/shared/api", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@fastchat/shared/api")>();
	return {
		...actual,
		adminListUsers: mocks.adminListUsers,
		adminPatchUser: mocks.adminPatchUser,
	};
});

async function flush(milliseconds = 300): Promise<void> {
	await act(async () => {
		await new Promise((resolve) => setTimeout(resolve, milliseconds));
	});
}

beforeEach(() => {
	vi.clearAllMocks();
	mocks.adminListUsers.mockImplementation(
		async (_token: string, _query: string, offset: number) => ({
			users: offset === 0 ? users.slice(0, 2) : users.slice(2),
			total: users.length,
			offset,
			limit: 50,
		}),
	);
});

describe("AdminUsers pagination", () => {
	it("loads the next page and appends users to the list", async () => {
		const rendered = await renderScreen(
			<AdminUsers token="tok" userId="me:test" />,
		);
		try {
			await flush();
			expect(mocks.adminListUsers).toHaveBeenCalledWith("tok", "", 0);
			expect(findAllByText(rendered.container, "Ada").length).toBeGreaterThan(
				0,
			);
			expect(findAllByTestId(rendered.container, USERS_MORE).length).toBe(1);

			await pressByTestId(rendered.container, USERS_MORE);
			await flush(0);
			expect(mocks.adminListUsers).toHaveBeenLastCalledWith("tok", "", 2);
			expect(findAllByText(rendered.container, "Cara").length).toBeGreaterThan(
				0,
			);
			expect(findAllByTestId(rendered.container, USERS_MORE).length).toBe(0);
		} finally {
			await rendered.unmount();
		}
	});
});
