import { getEvents } from "../runtime.ts";
import { metaRepo } from "../storage.ts";

export interface LocalLockSettings {
	inactivityMs: number | null;
	backgroundMs: number | null;
	lockOnFreeze: boolean;
	lockAfterSleep: boolean;
}

const SETTINGS_META = "e2ee.lockSettings";
const LOCAL_LOCK_SETTINGS_EVENT = "fastchat-local-lock-settings";
const SETTINGS_CHANNEL = "fastchat-lock-settings";

export const DEFAULT_LOCK_SETTINGS: LocalLockSettings = {
	inactivityMs: 15 * 60 * 1000,
	backgroundMs: 5 * 60 * 1000,
	lockOnFreeze: true,
	lockAfterSleep: true,
};

export async function getLocalLockSettings(): Promise<LocalLockSettings> {
	const value = await metaRepo.get(SETTINGS_META);
	if (value === null || typeof value !== "object") {
		return DEFAULT_LOCK_SETTINGS;
	}
	const raw = value as Partial<LocalLockSettings>;
	const ms = (
		candidate: unknown,
		fallback: number | null,
		allowZero = false,
	) =>
		candidate === null
			? null
			: typeof candidate === "number" &&
					Number.isFinite(candidate) &&
					(candidate > 0 || (allowZero && candidate === 0))
				? candidate
				: fallback;
	return {
		inactivityMs: ms(raw.inactivityMs, DEFAULT_LOCK_SETTINGS.inactivityMs),
		backgroundMs: ms(
			raw.backgroundMs,
			DEFAULT_LOCK_SETTINGS.backgroundMs,
			true,
		),
		lockOnFreeze:
			typeof raw.lockOnFreeze === "boolean"
				? raw.lockOnFreeze
				: DEFAULT_LOCK_SETTINGS.lockOnFreeze,
		lockAfterSleep:
			typeof raw.lockAfterSleep === "boolean"
				? raw.lockAfterSleep
				: DEFAULT_LOCK_SETTINGS.lockAfterSleep,
	};
}

export async function setLocalLockSettings(
	settings: LocalLockSettings,
): Promise<void> {
	await metaRepo.setNoNotify(SETTINGS_META, settings);
	const events = getEvents();
	events.emit(LOCAL_LOCK_SETTINGS_EVENT);
	events.broadcast(SETTINGS_CHANNEL, { changed: true });
}

export function onLocalLockSettingsChanged(listener: () => void): () => void {
	const events = getEvents();
	const offLocal = events.on(LOCAL_LOCK_SETTINGS_EVENT, () => listener());
	const offRemote = events.onBroadcast(SETTINGS_CHANNEL, () => listener());
	return () => {
		offLocal();
		offRemote();
	};
}
