import { act } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
	findAllByText,
	findByTestId,
	pressByTestId,
	renderScreen,
} from "../../../test/renderScreen.tsx";
import { NotificationsCard } from "../NotificationsCard.tsx";

const NTFY = "io.heckel.ntfy";
const NTFY_ENDPOINT = "https://ntfy.sh/topic?up=1";
const NTFY_NEW_ENDPOINT = "https://ntfy.sh/newtopic?up=1";
const TEST_BUTTON = "notifications-test";

interface DiagnosticsShape {
	available: boolean;
	distributors: string[];
	savedDistributor: string | null;
	ackDistributor: string | null;
	storedDistributor: string | null;
	permission: "default" | "denied" | "granted";
	storedEndpoint: string | null;
	storedPubKey: string | null;
	storedAuth: string | null;
}

const mocks = vi.hoisted(() => {
	const noop = () => undefined;
	return {
		diagnostics: {
			available: true,
			distributors: [] as string[],
			savedDistributor: null as string | null,
			ackDistributor: null as string | null,
			storedDistributor: null as string | null,
			permission: "default",
			storedEndpoint: null as string | null,
			storedPubKey: null as string | null,
			storedAuth: null as string | null,
		},
		ensureUnifiedPushPayloadSecret: vi.fn(async () => "payload-secret"),
		subscribePush: vi.fn(async () => ({ subscription: {} })),
		unsubscribePush: vi.fn(async () => ({ status: "ok" })),
		sendTestPush: vi.fn(async () => ({
			subscriptions: 1,
			delivered: 1,
			errors: [] as string[],
		})),
		requestPermission: vi.fn(async () => "granted"),
		portSubscribe: vi.fn(async () => ({
			endpoint: "https://ntfy.sh/newtopic?up=1",
			keys: { p256dh: "", auth: "" },
		})),
		portUnsubscribe: vi.fn(async () => undefined),
		refreshPermission: vi.fn(async () => "granted"),
		openDistributor: vi.fn(async () => true),
		endpointListeners: [] as Array<() => void>,
		noop,
	};
});

vi.mock("../../../platform/push.ts", () => ({
	createUnifiedPushPort: () => ({
		mode: "unifiedpush",
		isAvailable: () => true,
		permission: () => mocks.diagnostics.permission,
		requestPermission: mocks.requestPermission,
		getSubscriptionJSON: async () => null,
		subscribe: mocks.portSubscribe,
		unsubscribe: mocks.portUnsubscribe,
	}),
	ensureUnifiedPushPayloadSecret: mocks.ensureUnifiedPushPayloadSecret,
	getUnifiedPushDiagnostics: async () => mocks.diagnostics,
	refreshPushPermission: mocks.refreshPermission,
	openUnifiedPushDistributor: mocks.openDistributor,
	subscribeUnifiedPushEndpointEvents: (listener: () => void) => {
		mocks.endpointListeners.push(listener);
		return () => undefined;
	},
}));

vi.mock("@fastchat/shared/api/misc", () => ({
	sendTestPush: mocks.sendTestPush,
	subscribePush: mocks.subscribePush,
	unsubscribePush: mocks.unsubscribePush,
}));

function setDiagnostics(overrides: Partial<DiagnosticsShape>): void {
	mocks.diagnostics = {
		available: true,
		distributors: [],
		savedDistributor: null,
		ackDistributor: null,
		storedDistributor: null,
		permission: "default",
		storedEndpoint: null,
		storedPubKey: null,
		storedAuth: null,
		...overrides,
	};
}

async function flush(): Promise<void> {
	await act(async () => {
		await new Promise((resolve) => setTimeout(resolve, 0));
	});
}

beforeEach(() => {
	vi.clearAllMocks();
	mocks.refreshPermission.mockResolvedValue("granted");
	mocks.requestPermission.mockResolvedValue("granted");
	mocks.subscribePush.mockResolvedValue({ subscription: {} });
	mocks.unsubscribePush.mockResolvedValue({ status: "ok" });
	mocks.sendTestPush.mockResolvedValue({
		subscriptions: 1,
		delivered: 1,
		errors: [],
	});
	mocks.portSubscribe.mockResolvedValue({
		endpoint: NTFY_NEW_ENDPOINT,
		keys: { p256dh: "", auth: "" },
	});
	mocks.portUnsubscribe.mockResolvedValue(undefined);
	mocks.openDistributor.mockResolvedValue(true);
	mocks.endpointListeners.length = 0;
	setDiagnostics({});
});

describe("NotificationsCard", () => {
	it("renders diagnostics and allows requesting permission", async () => {
		const rendered = await renderScreen(<NotificationsCard token="tok" />);
		try {
			await flush();
			expect(
				findAllByText(rendered.container, "Notifications").length,
			).toBeGreaterThan(0);
			expect(
				findAllByText(rendered.container, "Allow notifications").length,
			).toBeGreaterThan(0);
			await pressByTestId(rendered.container, "notifications-allow");
			await flush();
			expect(mocks.requestPermission).toHaveBeenCalled();
			expect(
				findAllByText(
					rendered.container,
					"Distributor: No distributor installed",
				).length,
			).toBeGreaterThan(0);
		} finally {
			await rendered.unmount();
		}
	});

	it("shows a red server rejection and Retry, then refresh confirms after fix", async () => {
		setDiagnostics({
			permission: "granted",
			distributors: [NTFY],
			savedDistributor: NTFY,
			storedEndpoint: NTFY_ENDPOINT,
			storedPubKey: "",
			storedAuth: "",
		});
		mocks.subscribePush.mockRejectedValueOnce(
			Object.assign(new Error("http 400: invalid push endpoint"), {
				status: 400,
			}),
		);
		const rendered = await renderScreen(<NotificationsCard token="tok" />);
		try {
			await flush();
			expect(
				findAllByText(
					rendered.container,
					"Server: Server rejected the push subscription. Update the server or check push.ntfy_url.",
				).length,
			).toBeGreaterThan(0);
			expect(
				findByTestId(rendered.container, "notifications-connect"),
			).toBeDefined();
			expect(findAllByText(rendered.container, "Retry").length).toBeGreaterThan(
				0,
			);

			await pressByTestId(rendered.container, "notifications-refresh");
			await flush();
			expect(
				findAllByText(rendered.container, "Server: Subscription confirmed")
					.length,
			).toBeGreaterThan(0);
			expect(
				findAllByText(rendered.container, "Status updated").length,
			).toBeGreaterThan(0);
			expect(findByTestId(rendered.container, TEST_BUTTON)).toBeDefined();
		} finally {
			await rendered.unmount();
		}
	});

	it("connects when permission is granted and no topic exists yet", async () => {
		setDiagnostics({
			permission: "granted",
			distributors: [NTFY],
			savedDistributor: NTFY,
		});
		const rendered = await renderScreen(<NotificationsCard token="tok" />);
		try {
			await flush();
			expect(
				findAllByText(rendered.container, "Connect").length,
			).toBeGreaterThan(0);
			await pressByTestId(rendered.container, "notifications-connect");
			await flush();
			expect(mocks.portSubscribe).toHaveBeenCalled();
			expect(mocks.subscribePush).toHaveBeenCalledWith(
				"tok",
				NTFY_NEW_ENDPOINT,
				"",
				"",
				"payload-secret",
			);
			expect(
				findAllByText(rendered.container, "Push notifications connected")
					.length,
			).toBeGreaterThan(0);
		} finally {
			await rendered.unmount();
		}
	});

	it("sends a test push through the server without re-subscribing", async () => {
		setDiagnostics({
			permission: "granted",
			distributors: [NTFY],
			savedDistributor: NTFY,
			storedEndpoint: NTFY_ENDPOINT,
			storedPubKey: "",
			storedAuth: "",
		});
		const rendered = await renderScreen(<NotificationsCard token="tok" />);
		try {
			await flush();
			const before = mocks.subscribePush.mock.calls.length;
			await pressByTestId(rendered.container, TEST_BUTTON);
			await flush();
			expect(mocks.subscribePush.mock.calls.length).toBe(before);
			expect(mocks.sendTestPush).toHaveBeenCalledWith("tok");
			expect(
				findAllByText(
					rendered.container,
					"Test push accepted by the push service",
				).length,
			).toBeGreaterThan(0);
		} finally {
			await rendered.unmount();
		}
	});

	it("reports a missing server subscription in red", async () => {
		setDiagnostics({
			permission: "granted",
			distributors: [NTFY],
			savedDistributor: NTFY,
			storedEndpoint: NTFY_ENDPOINT,
			storedPubKey: "",
			storedAuth: "",
		});
		mocks.sendTestPush.mockResolvedValueOnce({
			subscriptions: 0,
			delivered: 0,
			errors: [],
		});
		const rendered = await renderScreen(<NotificationsCard token="tok" />);
		try {
			await flush();
			await pressByTestId(rendered.container, TEST_BUTTON);
			await flush();
			expect(
				findAllByText(
					rendered.container,
					"Server has no push subscription for this account. Press Connect.",
				).length,
			).toBeGreaterThan(0);
		} finally {
			await rendered.unmount();
		}
	});

	it("shows the real delivery error from the server", async () => {
		setDiagnostics({
			permission: "granted",
			distributors: [NTFY],
			savedDistributor: NTFY,
			storedEndpoint: NTFY_ENDPOINT,
			storedPubKey: "",
			storedAuth: "",
		});
		mocks.sendTestPush.mockResolvedValueOnce({
			subscriptions: 1,
			delivered: 0,
			errors: ["push service returned an error: 404"],
		});
		const rendered = await renderScreen(<NotificationsCard token="tok" />);
		try {
			await flush();
			await pressByTestId(rendered.container, TEST_BUTTON);
			await flush();
			expect(
				findAllByText(
					rendered.container,
					"The server could not deliver the test push: push service returned an error: 404",
				).length,
			).toBeGreaterThan(0);
		} finally {
			await rendered.unmount();
		}
	});
});
