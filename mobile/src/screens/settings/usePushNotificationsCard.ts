import {
	sendTestPush,
	subscribePush,
	unsubscribePush,
} from "@fastchat/shared/api/misc";
import {
	type PushSubscriptionData,
	parsePushSubscription,
} from "@fastchat/shared/notifications/pushSetup";
import { useCallback, useEffect, useRef, useState } from "react";
import { AppState, Linking } from "react-native";
import { useI18n } from "../../i18n/store.ts";
import {
	createUnifiedPushPort,
	ensureUnifiedPushPayloadSecret,
	getUnifiedPushDiagnostics,
	openUnifiedPushDistributor,
	refreshPushPermission,
	subscribeUnifiedPushEndpointEvents,
	type UnifiedPushDiagnostics,
} from "../../platform/push.ts";

export const REQUEST_FAILED_KEY = "Request failed";
export const NO_DISTRIBUTOR_KEY = "No distributor installed";
export const DISTRIBUTOR_INSTALL_URL =
	"https://f-droid.org/packages/io.heckel.ntfy/";

export type PushServerStatus = "idle" | "checking" | "synced" | "error";

export interface PushNotice {
	kind: "success" | "error";
	text: string;
}

type Translate = (key: string) => string;
type Setter<T> = (value: T) => void;

const NTFY_DISTRIBUTOR = "io.heckel.ntfy";

export function distributorOf(
	diagnostics: UnifiedPushDiagnostics | null,
): string | null {
	return (
		diagnostics?.savedDistributor ??
		diagnostics?.ackDistributor ??
		diagnostics?.storedDistributor ??
		(diagnostics?.distributors.includes(NTFY_DISTRIBUTOR) === true
			? NTFY_DISTRIBUTOR
			: null)
	);
}

function isNtfyDistributor(distributor: string | null): boolean {
	return distributor === NTFY_DISTRIBUTOR;
}

function errorMessage(err: unknown): string {
	if (err instanceof Error) return err.message;
	return typeof err === "string" ? err : "";
}

function errorStatus(err: unknown): number | null {
	if (typeof err === "object" && err !== null && "status" in err) {
		const status = (err as { status?: unknown }).status;
		if (typeof status === "number") return status;
	}
	const match = /^http (\d{3})/.exec(errorMessage(err));
	return match === null ? null : Number(match[1]);
}

export function describePushError(
	err: unknown,
	ntfy: boolean,
	t: Translate,
): string {
	const message = errorMessage(err);
	if (message.includes("NO_DISTRIBUTOR_SELECTED")) {
		return t("Choose a distributor to receive push notifications");
	}
	if (message.includes("NO_DISTRIBUTOR")) return t(NO_DISTRIBUTOR_KEY);
	if (message.includes("endpoint not yet available")) {
		return ntfy
			? t("Open ntfy and try again")
			: t("Open the distributor and try again");
	}
	if (/network request failed|failed to fetch|load failed/i.test(message)) {
		return t("Could not reach server");
	}
	const status = errorStatus(err);
	if (status === 400) {
		return t(
			"Server rejected the push subscription. Update the server or check push.ntfy_url.",
		);
	}
	if (status === 401 || status === 403) {
		return t("Session expired. Sign in again.");
	}
	const detail = message.trim();
	return detail === ""
		? t(REQUEST_FAILED_KEY)
		: `${t(REQUEST_FAILED_KEY)}: ${detail}`;
}

interface SyncResult {
	ok: boolean;
	error?: string;
}

interface CardIO {
	token?: string;
	t: Translate;
	setDiagnostics: Setter<UnifiedPushDiagnostics | null>;
	setBusy: Setter<boolean>;
	setNotice: Setter<PushNotice | null>;
	syncSubscription: (
		endpoint: PushSubscriptionData,
		ntfy: boolean,
	) => Promise<SyncResult>;
	resetServer: () => void;
}

async function connectFlow(
	io: CardIO,
	diag: UnifiedPushDiagnostics,
	announce: boolean,
): Promise<SyncResult> {
	const ntfy = isNtfyDistributor(distributorOf(diag));
	let parsed: PushSubscriptionData | null = null;
	if (diag.storedEndpoint !== null) {
		parsed = {
			endpoint: diag.storedEndpoint,
			p256dh: diag.storedPubKey ?? "",
			auth: diag.storedAuth ?? "",
		};
	} else {
		const subscribed = await createUnifiedPushPort().subscribe(
			new Uint8Array(0),
		);
		parsed = parsePushSubscription(subscribed, { requireKeys: false });
		if (parsed === null) throw new Error("invalid push subscription");
	}
	const result = await io.syncSubscription(parsed, ntfy);
	const fresh = await getUnifiedPushDiagnostics();
	io.setDiagnostics(fresh);
	if (announce) {
		io.setNotice(
			result.ok
				? { kind: "success", text: io.t("Push notifications connected") }
				: { kind: "error", text: result.error ?? io.t(REQUEST_FAILED_KEY) },
		);
	} else if (!result.ok) {
		io.setNotice({
			kind: "error",
			text: result.error ?? io.t(REQUEST_FAILED_KEY),
		});
	}
	return result;
}

async function runWithBusy(
	io: CardIO,
	action: () => Promise<void>,
): Promise<void> {
	io.setBusy(true);
	io.setNotice(null);
	try {
		await action();
	} catch (err) {
		console.warn("push settings action failed", err);
		const diag = await getUnifiedPushDiagnostics().catch(() => null);
		io.setNotice({
			kind: "error",
			text: describePushError(
				err,
				isNtfyDistributor(distributorOf(diag)),
				io.t,
			),
		});
	} finally {
		io.setBusy(false);
	}
}

async function handleRefresh(io: CardIO): Promise<void> {
	await refreshPushPermission();
	const diag = await getUnifiedPushDiagnostics();
	io.setDiagnostics(diag);
	if (diag.storedEndpoint !== null) {
		const result = await io.syncSubscription(
			{
				endpoint: diag.storedEndpoint,
				p256dh: diag.storedPubKey ?? "",
				auth: diag.storedAuth ?? "",
			},
			isNtfyDistributor(distributorOf(diag)),
		);
		io.setNotice(
			result.ok
				? { kind: "success", text: io.t("Status updated") }
				: { kind: "error", text: result.error ?? io.t(REQUEST_FAILED_KEY) },
		);
		return;
	}
	if (diag.permission === "granted" && diag.distributors.length > 0) {
		await connectFlow(io, diag, true);
		return;
	}
	if (diag.distributors.length === 0) {
		io.setNotice({ kind: "error", text: io.t(NO_DISTRIBUTOR_KEY) });
		return;
	}
	io.setNotice({ kind: "success", text: io.t("Status updated") });
}

async function handleAllow(io: CardIO): Promise<void> {
	const permission = await createUnifiedPushPort().requestPermission();
	const diag = await getUnifiedPushDiagnostics();
	io.setDiagnostics(diag);
	if (permission !== "granted") {
		io.setNotice({
			kind: "error",
			text: io.t("Notification permission denied"),
		});
		return;
	}
	if (diag.distributors.length === 0) {
		io.setNotice({ kind: "error", text: io.t(NO_DISTRIBUTOR_KEY) });
		return;
	}
	await connectFlow(io, diag, true);
}

async function handleConnect(io: CardIO): Promise<void> {
	const diag = await getUnifiedPushDiagnostics();
	io.setDiagnostics(diag);
	if (diag.distributors.length === 0) {
		io.setNotice({ kind: "error", text: io.t(NO_DISTRIBUTOR_KEY) });
		return;
	}
	await connectFlow(io, diag, true);
}

async function handleDisconnect(io: CardIO): Promise<void> {
	const diag = await getUnifiedPushDiagnostics();
	io.setDiagnostics(diag);
	if (
		io.token !== undefined &&
		io.token !== "" &&
		diag.storedEndpoint !== null
	) {
		await unsubscribePush(io.token, diag.storedEndpoint).catch(
			(err: unknown) => {
				console.warn("push unsubscribe failed", err);
			},
		);
	}
	await createUnifiedPushPort().unsubscribe();
	io.resetServer();
	io.setDiagnostics(await getUnifiedPushDiagnostics());
	io.setNotice({ kind: "success", text: io.t("Disconnected") });
}

// The test goes through the server and the push service instead of showing a
// local notification: only that path proves the push pipeline works.
async function handleSendTest(io: CardIO): Promise<void> {
	if (io.token === undefined || io.token === "") {
		io.setNotice({
			kind: "error",
			text: io.t("Session expired. Sign in again."),
		});
		return;
	}
	const result = await sendTestPush(io.token);
	if (result.subscriptions === 0) {
		io.setNotice({
			kind: "error",
			text: io.t(
				"Server has no push subscription for this account. Press Connect.",
			),
		});
		return;
	}
	if (result.delivered === 0) {
		const detail = result.errors?.[0] ?? "";
		io.setNotice({
			kind: "error",
			text:
				detail === ""
					? io.t("The server could not deliver the test push")
					: `${io.t("The server could not deliver the test push")}: ${detail}`,
		});
		return;
	}
	io.setNotice({
		kind: "success",
		text: io.t("Test push accepted by the push service"),
	});
}

async function handleOpenDistributor(io: CardIO): Promise<void> {
	const diag = await getUnifiedPushDiagnostics();
	io.setDiagnostics(diag);
	const distributor = distributorOf(diag);
	const opened = await openUnifiedPushDistributor(distributor);
	if (!opened) throw new Error("distributor was not opened");
}

async function handleInstallNtfy(_io: CardIO): Promise<void> {
	await Linking.openURL(DISTRIBUTOR_INSTALL_URL);
}

export function usePushNotificationsCard(token?: string) {
	const { t } = useI18n();
	const [diagnostics, setDiagnostics] = useState<UnifiedPushDiagnostics | null>(
		null,
	);
	const [busy, setBusy] = useState(false);
	const [notice, setNotice] = useState<PushNotice | null>(null);
	const [serverStatus, setServerStatus] = useState<PushServerStatus>("idle");
	const [serverError, setServerError] = useState<string | null>(null);
	const syncSeqRef = useRef(0);

	const resetServer = useCallback((): void => {
		syncSeqRef.current += 1;
		setServerStatus("idle");
		setServerError(null);
	}, []);

	const syncSubscription = useCallback(
		async (
			endpoint: PushSubscriptionData,
			ntfy: boolean,
		): Promise<SyncResult> => {
			if (token === undefined || token === "") {
				setServerStatus("idle");
				setServerError(null);
				return { ok: true };
			}
			const seq = ++syncSeqRef.current;
			setServerStatus("checking");
			setServerError(null);
			try {
				const secret = await ensureUnifiedPushPayloadSecret();
				await subscribePush(
					token,
					endpoint.endpoint,
					endpoint.p256dh,
					endpoint.auth,
					secret,
				);
				if (seq !== syncSeqRef.current) return { ok: true };
				setServerStatus("synced");
				return { ok: true };
			} catch (err) {
				console.warn("push subscription sync failed", err);
				const text = describePushError(err, ntfy, t);
				if (seq === syncSeqRef.current) {
					setServerStatus("error");
					setServerError(text);
				}
				return { ok: false, error: text };
			}
		},
		[token, t],
	);

	useEffect(() => {
		let cancelled = false;
		const run = async (): Promise<void> => {
			try {
				const diag = await getUnifiedPushDiagnostics();
				if (cancelled) return;
				setDiagnostics(diag);
				if (
					diag.storedEndpoint !== null &&
					token !== undefined &&
					token !== ""
				) {
					await syncSubscription(
						{
							endpoint: diag.storedEndpoint,
							p256dh: diag.storedPubKey ?? "",
							auth: diag.storedAuth ?? "",
						},
						isNtfyDistributor(distributorOf(diag)),
					);
				} else if (!cancelled) {
					resetServer();
				}
			} catch (err) {
				console.warn("push diagnostics failed", err);
			}
		};
		void run();
		const unsubscribeEndpoint = subscribeUnifiedPushEndpointEvents(() => {
			void run();
		});
		const appStateSubscription = AppState.addEventListener("change", (next) => {
			if (next === "active") void run();
		});
		return () => {
			cancelled = true;
			unsubscribeEndpoint();
			appStateSubscription.remove();
		};
	}, [token, syncSubscription, resetServer]);

	const run = useCallback(
		(action: (context: CardIO) => Promise<void>): void => {
			const context: CardIO = {
				token,
				t,
				setDiagnostics,
				setBusy,
				setNotice,
				syncSubscription,
				resetServer,
			};
			void runWithBusy(context, () => action(context));
		},
		[token, t, syncSubscription, resetServer],
	);

	const distributor = distributorOf(diagnostics);
	const hasDistributor = (diagnostics?.distributors.length ?? 0) > 0;
	return {
		diagnostics,
		distributor,
		distributorIsNtfy: isNtfyDistributor(distributor),
		hasDistributor,
		hasEndpoint: diagnostics?.storedEndpoint != null,
		permissionGranted: diagnostics?.permission === "granted",
		serverStatus,
		serverError,
		busy,
		notice,
		refresh: () => run(handleRefresh),
		allowNotifications: () => run(handleAllow),
		connect: () => run(handleConnect),
		disconnect: () => run(handleDisconnect),
		sendTest: () => run(handleSendTest),
		openDistributor: () => run(handleOpenDistributor),
		installNtfy: () => run(handleInstallNtfy),
	};
}
