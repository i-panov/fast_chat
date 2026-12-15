import { beforeEach, describe, expect, it, vi } from "vitest";
import { setActiveAccountKey } from "../db/init.ts";
import { metaRepo } from "../db/metaRepo.ts";
import {
	clearLocalKeys,
	confirmIdentityReplacement,
	confirmNewKey,
	ensureAccountKeys,
	getAccountScope,
	getMyKeyPair,
	onIdentityReplacementNeeded,
	onNewKeyConfirmationNeeded,
} from "./keys.ts";

vi.mock("../../../packages/shared/src/api/index.ts", () => ({
	uploadPublicKey: vi.fn(),
	getPublicKey: vi.fn(),
	getKeyBackup: vi.fn(() => {
		throw new Error("http 404: no key backup");
	}),
	getSessions: vi.fn(() =>
		Promise.resolve({
			currentSessionId: "s1",
			sessions: [{ id: "s1", current: true }],
		}),
	),
	setKeyBackup: vi.fn(),
	deleteKeyBackup: vi.fn(),
}));

const { getPublicKey, uploadPublicKey } = await import(
	"../../../packages/shared/src/api/index.ts"
);

let scopeCounter = 0;

beforeEach(() => {
	// Fresh scope per test: the module keeps an in-memory key cache that
	// the global IDB reset does not clear.
	setActiveAccountKey(`keys-${scopeCounter++}:test`);
	vi.clearAllMocks();
});

describe("keys local handling", () => {
	it("returns null without stored keys", async () => {
		expect(await getMyKeyPair()).toBeNull();
	});

	it("returns null for malformed stored keys", async () => {
		await metaRepo.setNoNotify("e2ee.publicKey", 123);
		await metaRepo.setNoNotify("e2ee.privateKey", 456);

		expect(await getMyKeyPair()).toBeNull();
	});

	it("requires a session to generate keys", async () => {
		await expect(ensureAccountKeys(undefined)).rejects.toThrow(
			"cannot generate E2E keys without an active session",
		);
	});

	it("keeps working when the public-key upload fails", async () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		vi.mocked(uploadPublicKey).mockRejectedValueOnce(new Error("down"));

		confirmNewKey();
		const kp = await ensureAccountKeys("tok");

		expect(kp.publicKey).toBeTruthy();
		expect(warn).toHaveBeenCalled();
		warn.mockRestore();
	});

	it("retries a previously failed upload", async () => {
		vi.mocked(uploadPublicKey).mockRejectedValueOnce(new Error("down"));
		confirmNewKey();
		const kp = await ensureAccountKeys("tok");

		vi.mocked(uploadPublicKey).mockResolvedValue({ status: "ok" });
		const again = await ensureAccountKeys("tok");

		expect(again.publicKey).toBe(kp.publicKey);
		expect(vi.mocked(uploadPublicKey)).toHaveBeenCalledTimes(2);
	});

	it("replays a pending new-key prompt once and drops it on logout", async () => {
		const scope = getAccountScope();
		await expect(ensureAccountKeys("token-a")).rejects.toThrow();

		const events: Array<{ token: string; scope?: string }> = [];
		const listen = () =>
			onNewKeyConfirmationNeeded((token, eventScope) => {
				events.push({ token, scope: eventScope });
			});

		const off = listen();
		expect(events).toEqual([{ token: "token-a", scope }]);
		off();

		await clearLocalKeys(scope);
		const offAfterLogout = listen();
		expect(events).toEqual([{ token: "token-a", scope }]);
		offAfterLogout();
	});

	it("drops a pending new-key prompt after confirmation", async () => {
		await expect(ensureAccountKeys("token-a")).rejects.toThrow();
		confirmNewKey();

		const events: string[] = [];
		const off = onNewKeyConfirmationNeeded((token) => events.push(token));
		expect(events).toEqual([]);
		off();
	});

	it("replays pending identity replacement once and drops it on logout", async () => {
		const scope = getAccountScope();
		vi.mocked(getPublicKey).mockResolvedValue({
			publicKey: "published-key",
			identityPublicKey: "published-identity",
			masterKeyVersion: 1,
		});
		confirmNewKey();
		await expect(ensureAccountKeys("token-a")).rejects.toThrow();

		const events: Array<{ token: string; scope?: string }> = [];
		const listen = () =>
			onIdentityReplacementNeeded((token, eventScope) => {
				events.push({ token, scope: eventScope });
			});

		const off = listen();
		expect(events).toEqual([{ token: "token-a", scope }]);
		off();

		await clearLocalKeys(scope);
		const offAfterLogout = listen();
		expect(events).toEqual([{ token: "token-a", scope }]);
		offAfterLogout();
	});

	it("drops a pending identity replacement after confirmation", async () => {
		vi.mocked(getPublicKey).mockResolvedValue({
			publicKey: "published-key",
			identityPublicKey: "published-identity",
			masterKeyVersion: 1,
		});
		confirmNewKey();
		await expect(ensureAccountKeys("token-a")).rejects.toThrow();
		confirmIdentityReplacement();

		const events: string[] = [];
		const off = onIdentityReplacementNeeded((token) => events.push(token));
		expect(events).toEqual([]);
		off();
	});
});
