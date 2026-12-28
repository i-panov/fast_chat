import type { StoredAccount } from "@fastchat/shared/types/session";
import * as Clipboard from "expo-clipboard";
import { act } from "react";
import { Alert } from "react-native";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { MobileSessionController } from "../../../app/MobileSession.ts";
import { consumeSystemBack } from "../../../app/navigation/useSystemBack.ts";
import { setLocale } from "../../../i18n/store.ts";
import type { MobilePlatform } from "../../../platform/runtime.ts";
import {
	changeTextByTestId,
	findAllByTestId,
	findAllByText,
	findByTestId,
	pressByTestId,
	renderScreen,
} from "../../../test/renderScreen.tsx";
import { ProfileScreen } from "./ProfileScreen.tsx";

const mocks = vi.hoisted(() => ({
	getMyProfile: vi.fn(),
	updateProfile: vi.fn(),
	uploadFile: vi.fn(),
	uploadUserAvatar: vi.fn(),
	pickImageFile: vi.fn(),
	subscribePush: vi.fn(async () => ({ subscription: {} })),
	unsubscribePush: vi.fn(async () => ({ status: "ok" })),
	sendTestPush: vi.fn(async () => ({
		subscriptions: 0,
		delivered: 0,
		errors: [],
	})),
	requestPermission: vi.fn(async () => "granted"),
	getConfig: vi.fn(async () => ({ buildNumber: "42" })),
	diagnostics: {
		available: true,
		distributors: ["io.heckel.ntfy"],
		savedDistributor: "io.heckel.ntfy",
		ackDistributor: null,
		storedDistributor: null,
		permission: "granted" as const,
		storedEndpoint: null,
		storedPubKey: null,
		storedAuth: null,
	},
}));

vi.mock("@fastchat/shared/api", () => ({
	getMyProfile: mocks.getMyProfile,
	updateProfile: mocks.updateProfile,
	uploadFile: mocks.uploadFile,
	uploadUserAvatar: mocks.uploadUserAvatar,
}));

vi.mock("@fastchat/shared/api/misc", () => ({
	getConfig: mocks.getConfig,
	subscribePush: mocks.subscribePush,
	unsubscribePush: mocks.unsubscribePush,
	sendTestPush: mocks.sendTestPush,
}));

vi.mock("../../../app/pickImage.ts", () => ({
	pickImageFile: mocks.pickImageFile,
}));

vi.mock("../../../platform/push.ts", () => ({
	createUnifiedPushPort: () => ({
		mode: "unifiedpush",
		isAvailable: () => true,
		permission: () => mocks.diagnostics.permission,
		requestPermission: mocks.requestPermission,
		getSubscriptionJSON: async () => null,
		subscribe: vi.fn(async () => ({
			endpoint: "https://ntfy.sh/topic?up=1",
			keys: { p256dh: "", auth: "" },
		})),
		unsubscribe: vi.fn(async () => undefined),
	}),
	ensureUnifiedPushPayloadSecret: async () => "payload-secret",
	getUnifiedPushDiagnostics: async () => mocks.diagnostics,
	refreshPushPermission: async () => "granted",
	openUnifiedPushDistributor: async () => true,
	subscribeUnifiedPushEndpointEvents: () => () => undefined,
}));

function account(
	id: string,
	token: string,
	nick: string,
	extra: Partial<StoredAccount> = {},
): StoredAccount {
	return {
		token,
		email: `${nick.toLowerCase()}@example.com`,
		expiresAt: "2099-01-01T00:00:00Z",
		user: { id, nick, avatarUrl: `${nick.toLowerCase()}.png` },
		...extra,
	};
}

const NAME_INPUT = "profile-name-input";
const activeAccount = account("u1", "tok1", "Alice");
const otherAccount = account("u2", "tok2", "Bob");

function makeSession() {
	const spies = {
		updateAccountUser: vi.fn(),
		switchAccount: vi.fn(),
		removeAccount: vi.fn(),
		logoutAll: vi.fn(async () => undefined),
	};
	return {
		controller: spies as unknown as MobileSessionController,
		spies,
	};
}

async function renderProfile(options?: {
	accounts?: StoredAccount[];
	onAdmin?: () => void;
}) {
	const { controller, spies } = makeSession();
	const callbacks = {
		onBack: vi.fn(),
		onAddAccount: vi.fn(),
		onNotifications: vi.fn(),
		onSecurity: vi.fn(),
		onSessions: vi.fn(),
		onBlocked: vi.fn(),
		onLogout: vi.fn(),
	};
	const accounts = options?.accounts ?? [activeAccount];
	const snapshot = {
		accounts,
		activeAccount: accounts[0] ?? null,
		activeToken: accounts[0]?.token ?? null,
	};
	const rendered = await renderScreen(
		<ProfileScreen
			platform={{} as unknown as MobilePlatform}
			session={controller}
			snapshot={snapshot}
			onBack={callbacks.onBack}
			onAddAccount={callbacks.onAddAccount}
			onNotifications={callbacks.onNotifications}
			onSecurity={callbacks.onSecurity}
			onSessions={callbacks.onSessions}
			onBlocked={callbacks.onBlocked}
			onAdmin={options?.onAdmin}
			onLogout={callbacks.onLogout}
		/>,
	);
	return { rendered, session: spies, callbacks };
}

async function flush(): Promise<void> {
	await act(async () => {
		await new Promise((resolve) => setTimeout(resolve, 0));
	});
}

function confirmAlert() {
	const spy = vi.spyOn(Alert, "alert");
	spy.mockImplementation(((
		_title: string,
		_message?: string,
		buttons?: unknown[],
	) => {
		const list = buttons as
			| { style?: string; onPress?: () => void }[]
			| undefined;
		list?.find((button) => button.style === "destructive")?.onPress?.();
	}) as unknown as typeof Alert.alert);
	return spy;
}

beforeEach(() => {
	vi.restoreAllMocks();
	vi.clearAllMocks();
	setLocale("en");
	mocks.getMyProfile.mockResolvedValue({
		user: {
			id: "u1",
			nick: "Alice",
			displayName: "Alice",
			avatarUrl: "alice.png",
		},
	});
	mocks.updateProfile.mockResolvedValue({
		user: {
			id: "u1",
			nick: "Alice",
			displayName: "Alice New",
			avatarUrl: "alice.png",
		},
	});
	mocks.uploadFile.mockResolvedValue({ file: { id: "file1" } });
	mocks.uploadUserAvatar.mockResolvedValue({
		user: {
			id: "u1",
			nick: "Alice",
			displayName: "Alice",
			avatarUrl: "new.png",
		},
	});
	mocks.pickImageFile.mockResolvedValue({
		name: "avatar.jpg",
	});
	mocks.subscribePush.mockResolvedValue({ subscription: {} });
	mocks.unsubscribePush.mockResolvedValue({ status: "ok" });
	mocks.sendTestPush.mockResolvedValue({
		subscriptions: 0,
		delivered: 0,
		errors: [],
	});
	mocks.requestPermission.mockResolvedValue("granted");
	mocks.getConfig.mockResolvedValue({ buildNumber: "42" });
});

describe("ProfileScreen", () => {
	it("renders grouped settings, navigates and switches language", async () => {
		const onAdmin = vi.fn();
		const { rendered, callbacks } = await renderProfile({ onAdmin });
		try {
			await flush();
			expect(
				findAllByText(rendered.container, "Profile").length,
			).toBeGreaterThan(0);
			expect(findAllByText(rendered.container, "Alice").length).toBeGreaterThan(
				0,
			);
			expect(
				findAllByText(rendered.container, "alice@example.com").length,
			).toBeGreaterThan(0);
			expect(
				findAllByText(rendered.container, "Push notifications").length,
			).toBeGreaterThan(0);
			expect(
				findAllByTestId(rendered.container, "profile-refresh-cache").length,
			).toBe(0);
			expect(
				findAllByTestId(rendered.container, "profile-clear-data").length,
			).toBe(0);
			expect(
				findAllByTestId(rendered.container, "profile-logout-all").length,
			).toBe(0);

			await pressByTestId(rendered.container, "profile-security");
			await pressByTestId(rendered.container, "profile-sessions");
			await pressByTestId(rendered.container, "profile-blocked");
			await pressByTestId(rendered.container, "profile-admin");
			await pressByTestId(rendered.container, "profile-notifications");
			expect(callbacks.onSecurity).toHaveBeenCalled();
			expect(callbacks.onSessions).toHaveBeenCalled();
			expect(callbacks.onBlocked).toHaveBeenCalled();
			expect(onAdmin).toHaveBeenCalled();
			expect(callbacks.onNotifications).toHaveBeenCalled();

			await pressByTestId(rendered.container, "profile-language");
			expect(
				findAllByTestId(rendered.container, "settings-action-sheet").length,
			).toBe(1);
			await pressByTestId(rendered.container, "settings-action-language-ru");
			expect(
				findAllByText(rendered.container, "Профиль").length,
			).toBeGreaterThan(0);
			expect(
				findAllByTestId(rendered.container, "settings-action-sheet").length,
			).toBe(0);
		} finally {
			await rendered.unmount();
		}
	});

	it("hides the admin row when the account is not an admin", async () => {
		const { rendered } = await renderProfile();
		try {
			await flush();
			expect(findAllByTestId(rendered.container, "profile-admin").length).toBe(
				0,
			);
		} finally {
			await rendered.unmount();
		}
	});

	it("edits the display name inline and supports cancelling", async () => {
		const { rendered, session } = await renderProfile();
		try {
			await flush();
			await pressByTestId(rendered.container, "profile-edit-name");
			expect(findByTestId(rendered.container, NAME_INPUT).props.value).toBe(
				"Alice",
			);
			await changeTextByTestId(rendered.container, NAME_INPUT, "Alice New");
			await pressByTestId(rendered.container, "profile-name-save");
			await flush();
			expect(mocks.updateProfile).toHaveBeenCalledWith("tok1", "Alice New");
			expect(session.updateAccountUser).toHaveBeenCalledWith({
				id: "u1",
				nick: "Alice New",
				avatarUrl: "alice.png",
			});
			expect(
				findAllByText(rendered.container, "Display name saved").length,
			).toBeGreaterThan(0);

			await pressByTestId(rendered.container, "profile-edit-name");
			await changeTextByTestId(rendered.container, NAME_INPUT, "Discarded");
			let consumed = false;
			await act(async () => {
				consumed = consumeSystemBack();
			});
			expect(consumed).toBe(true);
			expect(findAllByTestId(rendered.container, NAME_INPUT).length).toBe(0);
			expect(mocks.updateProfile).toHaveBeenCalledTimes(1);
		} finally {
			await rendered.unmount();
		}
	});

	it("copies the user id to the clipboard", async () => {
		const copySpy = vi
			.spyOn(Clipboard, "setStringAsync")
			.mockResolvedValue(true);
		const { rendered } = await renderProfile();
		try {
			await flush();
			await pressByTestId(rendered.container, "profile-copy-id");
			await flush();
			expect(copySpy).toHaveBeenCalledWith("u1");
			expect(
				findAllByText(rendered.container, "Copied").length,
			).toBeGreaterThan(0);
		} finally {
			await rendered.unmount();
		}
	});

	it("uploads and removes the avatar from the avatar sheet", async () => {
		const { rendered, session } = await renderProfile();
		try {
			await flush();
			await pressByTestId(rendered.container, "profile-avatar");
			expect(
				findAllByTestId(rendered.container, "settings-action-upload-avatar")
					.length,
			).toBe(1);
			expect(
				findAllByTestId(rendered.container, "settings-action-remove-avatar")
					.length,
			).toBe(1);
			await pressByTestId(rendered.container, "settings-action-upload-avatar");
			await flush();
			expect(mocks.pickImageFile).toHaveBeenCalled();
			expect(mocks.uploadFile).toHaveBeenCalledWith(
				"tok1",
				expect.objectContaining({ name: "avatar.jpg" }),
			);
			expect(mocks.uploadUserAvatar).toHaveBeenCalledWith("tok1", "file1");
			expect(session.updateAccountUser).toHaveBeenCalledWith({
				id: "u1",
				nick: "Alice",
				avatarUrl: "new.png",
			});
			expect(
				findAllByText(rendered.container, "Avatar updated").length,
			).toBeGreaterThan(0);

			mocks.uploadUserAvatar.mockResolvedValueOnce({
				user: { id: "u1", nick: "Alice", displayName: "Alice" },
			});
			await pressByTestId(rendered.container, "profile-avatar");
			await pressByTestId(rendered.container, "settings-action-remove-avatar");
			await flush();
			expect(mocks.uploadUserAvatar).toHaveBeenLastCalledWith("tok1", "");
			expect(
				findAllByText(rendered.container, "Avatar removed").length,
			).toBeGreaterThan(0);
		} finally {
			await rendered.unmount();
		}
	});

	it("switches accounts and confirms destructive account actions", async () => {
		const alertSpy = confirmAlert();
		const { rendered, session, callbacks } = await renderProfile({
			accounts: [activeAccount, otherAccount],
		});
		try {
			await flush();
			await pressByTestId(rendered.container, "profile-account-u2");
			expect(session.switchAccount).toHaveBeenCalledWith("tok2");

			await pressByTestId(rendered.container, "profile-account-remove-u2");
			expect(session.removeAccount).toHaveBeenCalledWith("tok2");

			await pressByTestId(rendered.container, "profile-logout");
			expect(callbacks.onLogout).toHaveBeenCalled();

			await pressByTestId(rendered.container, "profile-logout-all");
			await flush();
			expect(session.logoutAll).toHaveBeenCalled();
			expect(alertSpy).toHaveBeenCalledTimes(3);
		} finally {
			await rendered.unmount();
		}
	});
});
