import type { Message } from "@fastchat/shared/types/api";
import { describe, expect, it } from "vitest";
import {
	findAllByText,
	pressByTestId,
	renderScreen,
} from "../../../../test/renderScreen.tsx";
import {
	collectIdentityChanges,
	IdentityChangeBanner,
	IdentityChangeNotice,
} from "../IdentityChange.tsx";

function message(partial: Partial<Message>): Message {
	return {
		id: "m1",
		chatId: "c1",
		fromId: "bob:test",
		fromNick: "bob",
		text: "",
		createdAt: "2026-12-20T12:00:00.000Z",
		...partial,
	};
}

describe("identity changes", () => {
	it("groups pending identity changes per sender", () => {
		const changes = collectIdentityChanges([
			message({
				id: "m1",
				undecryptableReason: "identity-changed",
				identityChange: {
					fromId: "bob:test",
					own: false,
					pinnedIdentityKey: "old",
					receivedIdentityKey: "new1",
				},
			}),
			message({
				id: "m2",
				undecryptableReason: "identity-changed",
				identityChange: {
					fromId: "bob:test",
					own: false,
					pinnedIdentityKey: "",
					receivedIdentityKey: "new2",
				},
			}),
		]);
		expect(changes).toHaveLength(1);
		expect(changes[0]?.pinnedIdentityKey).toBe("old");
		expect(changes[0]?.receivedIdentityKeys).toEqual(["new1", "new2"]);
	});

	it("renders a timeline notice and a confirmable banner", async () => {
		const rendered = await renderScreen(
			<>
				<IdentityChangeNotice nick="bob" time="12:00" />
				<IdentityChangeBanner
					changes={[
						{
							fromId: "bob:test",
							nick: "bob",
							pinnedIdentityKey: "old",
							receivedIdentityKeys: ["new"],
						},
					]}
				/>
			</>,
		);
		try {
			expect(
				findAllByText(rendered.container, "Signing key changed for bob · 12:00")
					.length,
			).toBeGreaterThan(0);
			expect(
				findAllByText(rendered.container, "Signing keys need confirmation")
					.length,
			).toBeGreaterThan(0);
			await pressByTestId(rendered.container, "identity-confirm-bob:test");
			expect(
				findAllByText(rendered.container, "Confirm the new signing key").length,
			).toBeGreaterThan(0);
		} finally {
			await rendered.unmount();
		}
	});
});
