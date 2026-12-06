import { MantineProvider } from "@mantine/core";
import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { setActiveAccountKey } from "../../db/init.ts";
import { metaRepo } from "../../db/metaRepo.ts";
import {
	generateIdentityKeyPair,
	identityFingerprint,
} from "../../e2ee/crypto.ts";
import {
	IDENTITY_PRIVATE_KEY_META,
	IDENTITY_PUBLIC_KEY_META,
} from "../../e2ee/keys.ts";
import "../../i18n.ts";
import { IdentityFingerprint } from "./IdentityFingerprint.tsx";

beforeEach(() => {
	setActiveAccountKey("alice:test");
});

describe("IdentityFingerprint", () => {
	it("shows the current account identity fingerprint", async () => {
		const identity = await generateIdentityKeyPair();
		await metaRepo.setNoNotifyFor(
			"alice:test",
			IDENTITY_PUBLIC_KEY_META,
			identity.publicKey,
		);
		await metaRepo.setNoNotifyFor(
			"alice:test",
			IDENTITY_PRIVATE_KEY_META,
			identity.privateKey,
		);

		render(
			<MantineProvider>
				<IdentityFingerprint />
			</MantineProvider>,
		);

		const expected = await identityFingerprint(identity.publicKey);
		expect(await screen.findByText(expected)).toBeTruthy();
		expect(screen.getByText("My signing key")).toBeTruthy();
	});
});
