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
	register(distributor?: string | null, vapid?: string | null): Promise<void>;
	openDistributor(distributor?: string | null): Promise<boolean>;
	unregister(): Promise<void>;
	computeWaveform?(uri: string, bars: number): Promise<number[]>;
	addListener(
		eventName: string,
		listener: (event: Record<string, unknown>) => void,
	): { remove(): void };
} | null>("FastChatUnifiedPush");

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
