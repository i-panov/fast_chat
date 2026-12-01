import { MantineProvider } from "@mantine/core";
import { render, renderHook, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { MemberInfo } from "../../../types/api.ts";
import {
	buildAuthorNames,
	MessageAuthor,
	useAuthorNames,
} from "./MessageAuthor.tsx";

function member(overrides: Partial<MemberInfo> = {}): MemberInfo {
	return {
		id: "bob:test",
		nick: "bob",
		username: "bob",
		displayName: "Bob B.",
		...overrides,
	};
}

describe("MessageAuthor", () => {
	it("prints the nick without a handle prefix", () => {
		render(
			<MantineProvider>
				<MessageAuthor nick="root_bot" />
			</MantineProvider>,
		);

		expect(screen.getByText("root_bot")).toBeTruthy();
		expect(document.body.textContent).not.toContain("@root_bot");
	});
});

// biome-ignore lint/security/noSecrets: the suite name is not a secret
describe("buildAuthorNames", () => {
	it("maps both the member id and the username to the display name", () => {
		const names = buildAuthorNames([member()]);

		// A message carries fromId; a reply preview only carries the nick the
		// parent was sent with, which is the username for humans.
		expect(names["bob:test"]).toBe("Bob B.");
		expect(names.bob).toBe("Bob B.");
	});

	it("falls back to the nick when the display name is missing or empty", () => {
		const names = buildAuthorNames([
			member({ id: "a:test", username: "a", displayName: undefined }),
			member({ id: "b:test", username: "b", displayName: "" }),
		]);

		expect(names["a:test"]).toBe("bob");
		expect(names["b:test"]).toBe("bob");
	});
});

describe("useAuthorNames", () => {
	it("keeps the map identity while only the array identity changes", () => {
		const { result, rerender } = renderHook(
			({ members }) => useAuthorNames(members),
			{ initialProps: { members: [member()] } },
		);
		const first = result.current;

		// The chat list rebuilds the members array on every notification.
		rerender({ members: [member({ online: true })] });
		expect(result.current).toBe(first);

		rerender({ members: [member({ displayName: "Robert" })] });
		expect(result.current).not.toBe(first);
		expect(result.current["bob:test"]).toBe("Robert");
	});
});
