import { requireOptionalNativeModule } from "expo";
import type {
	MessagePayload,
	NativePushEndpoint,
	UnifiedPushEvents,
} from "./types.ts";

export type {
	MessagePayload,
	NativePushEndpoint,
	RegistrationFailedPayload,
	UnifiedPushEvents,
} from "./types.ts";

export const FastChatUnifiedPushNative = requireOptionalNativeModule<{
	getDistributors(): string[];
	getSavedDistributor(): string | null;
	getAckDistributor(): string | null;
	getStoredEndpoint(): NativePushEndpoint | null;
	getPayloadSecret?(): string | null;
	setPayloadSecret?(secret: string): void;
	getDeviceProfile?(): { cores?: number; totalMemMb?: number } | null;
	consumeCallAction?(callId: string, action: string, nonce: string): boolean;
	register(distributor?: string | null, vapid?: string | null): Promise<void>;
	openDistributor(distributor?: string | null): Promise<boolean>;
	unregister(): Promise<void>;
	setContactAliases?(aliases: Record<string, string>): Promise<void>;
	clearContactAliases?(): Promise<void>;
	computeWaveform?(uri: string, bars: number): Promise<number[]>;
	addListener(
		eventName: string,
		listener: (event: Record<string, unknown>) => void,
	): { remove(): void };
} | null>("FastChatUnifiedPush");

export function consumeNativeCallAction(
	callId: string,
	action: string,
	nonce: string | null,
): boolean {
	const native = FastChatUnifiedPushNative;
	if (native === null || typeof native.consumeCallAction !== "function") {
		return false;
	}
	if (nonce === null || nonce === "") return false;
	try {
		return native.consumeCallAction(callId, action, nonce) === true;
	} catch {
		return false;
	}
}

export function getNativeDeviceProfile(): {
	cores?: number;
	totalMemMb?: number;
} | null {
	const native = FastChatUnifiedPushNative;
	if (native === null || typeof native.getDeviceProfile !== "function") {
		return null;
	}
	try {
		return native.getDeviceProfile() ?? null;
	} catch {
		return null;
	}
}

export function isUnifiedPushNativeAvailable(): boolean {
	return FastChatUnifiedPushNative !== null;
}

export function subscribeUnifiedPushEndpoint(
	listener: (endpoint: NativePushEndpoint) => void,
): () => void {
	if (FastChatUnifiedPushNative === null) return () => undefined;
	const subscription = FastChatUnifiedPushNative.addListener("endpoint", (event) => {
		listener(event as unknown as NativePushEndpoint);
	});
	return () => subscription.remove();
}

export function subscribeUnifiedPushMessages(
	listener: (payload: MessagePayload) => void,
): () => void {
	if (FastChatUnifiedPushNative === null) return () => undefined;
	const subscription = FastChatUnifiedPushNative.addListener("message", (event) => {
		listener(event as unknown as MessagePayload);
	});
	return () => subscription.remove();
}

export function subscribeUnifiedPushRegistrations(
	listener: (event: UnifiedPushEvents) => void,
): () => void {
	if (FastChatUnifiedPushNative === null) return () => undefined;
	const onRegistrationFailed = FastChatUnifiedPushNative.addListener(
		"registrationFailed",
		(event) => {
			const reason = event.reason;
			listener({
				type: "registrationFailed",
				reason: typeof reason === "string" ? reason : null,
			});
		},
	);
	const onUnregistered = FastChatUnifiedPushNative.addListener("unregistered", () => {
		listener({ type: "unregistered" });
	});
	return () => {
		onRegistrationFailed.remove();
		onUnregistered.remove();
	};
}

export async function computeNativeWaveform(
	uri: string,
	bars: number,
): Promise<number[]> {
	const native = FastChatUnifiedPushNative;
	if (native === null || typeof native.computeWaveform !== "function") {
		return [];
	}
	try {
		const peaks = await native.computeWaveform(uri, bars);
		return Array.isArray(peaks) ? peaks : [];
	} catch {
		return [];
	}
}

export const FastChatDownloadsNative = requireOptionalNativeModule<{
	showDownloadProgress(
		key: string,
		title: string,
		text: string,
		progress: number,
		indeterminate: boolean,
	): boolean;
	completeDownload(
		key: string,
		title: string,
		text: string,
		uri: string,
		mimeType: string,
	): boolean;
	hideDownload(key: string): void;
	openFile(uri: string, mimeType: string): Promise<boolean>;
	shareFiles(
		uris: string[],
		mimeTypes: string[],
		title: string,
	): Promise<boolean>;
}>("FastChatDownloads");

export async function syncNativeContactAliases(
	aliases: Record<string, string>,
): Promise<void> {
	const native = FastChatUnifiedPushNative;
	if (native === null || typeof native.setContactAliases !== "function") return;
	try {
		await native.setContactAliases(aliases);
	} catch {
		// Best-effort mirror: the in-app alias map stays authoritative.
	}
}

export async function clearNativeContactAliases(): Promise<void> {
	const native = FastChatUnifiedPushNative;
	if (native === null || typeof native.clearContactAliases !== "function") return;
	try {
		await native.clearContactAliases();
	} catch {
		// Best-effort mirror.
	}
}
