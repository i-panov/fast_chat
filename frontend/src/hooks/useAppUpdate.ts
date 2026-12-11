import { useCallback, useEffect, useRef, useState } from "react";
import { getConfig } from "../api.ts";
import { APP_VERSION } from "../appVersion.ts";

const DISMISSED_KEY = "update.dismissedWebClient";
// Sentinel stored when the prompt came from the service worker alone (no
// server version was known): dismissal must still work in that case.
const DISMISSED_SW = "sw";
const CHECK_INTERVAL_MS = 30 * 60 * 1000;

type SWHost = Pick<
	ServiceWorkerContainer,
	"getRegistration" | "controller" | "addEventListener" | "removeEventListener"
>;

// Feature-detect the service worker API surface we actually use: some
// environments expose `navigator.serviceWorker` as a partial stub (or null),
// and calling a missing method throws inside a root-level component.
function swHost(): SWHost | null {
	if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) {
		return null;
	}
	const host = navigator.serviceWorker as Partial<SWHost> | null | undefined;
	if (host == null || typeof host.getRegistration !== "function") {
		return null;
	}
	return host as SWHost;
}

function parseBuild(value: string | undefined): number | null {
	if (value === undefined || value.trim() === "") return null;
	const n = Number.parseInt(value, 10);
	return Number.isNaN(n) ? null : n;
}

function readDismissed(): string | null {
	try {
		return localStorage.getItem(DISMISSED_KEY);
	} catch {
		return null;
	}
}

/**
 * Watches for a newer deployment and offers a one-tap update. Two
 * independent signals feed the banner:
 *
 * - version compare: the baked frontend counter (`__APP_VERSION__`) against
 *   `webClientVersion` from the public /api/config, polled on mount, every
 *   30 minutes, and on visibility/online transitions. A client with no
 *   readable build of its own (an older bundle, "dev") counts as behind
 *   whenever the server advertises one. A dismissed version stays dismissed
 *   until the server advertises a newer one;
 * - service worker update: an `updatefound` worker that reaches "installed"
 *   while this page is controlled means fresh assets are already cached.
 *
 * The service worker activates immediately on install (`skipWaiting` +
 * `clients.claim`), so applying an update is a plain reload: the new worker
 * already serves the new assets. That is why mobile users need no hard
 * refresh — the banner button is the whole gesture.
 */
export function useAppUpdate(): {
	updateAvailable: boolean;
	// Why the banner is up: a newer advertised build (numbers are meaningful)
	// or a worker update with nothing honest to compare against.
	updateReason: "version" | "worker";
	serverVersion: string | null;
	applyUpdate: () => void;
	dismissUpdate: () => void;
} {
	const [serverVersion, setServerVersion] = useState<string | null>(null);
	const [swUpdated, setSwUpdated] = useState(false);
	const [dismissed, setDismissed] = useState<string | null>(null);
	// Mirrors `dismissed` for the click handler without re-creating it on
	// every server poll.
	const dismissedRef = useRef<string | null>(null);

	useEffect(() => {
		const stored = readDismissed();
		dismissedRef.current = stored;
		setDismissed(stored);

		let disposed = false;
		let registration: ServiceWorkerRegistration | undefined;
		const workerListeners: Array<() => void> = [];

		const trackWorker = (worker: ServiceWorker | null | undefined) => {
			if (worker == null || disposed) return;
			const onStateChange = () => {
				if (
					!disposed &&
					worker.state === "installed" &&
					swHost()?.controller != null
				) {
					setSwUpdated(true);
				}
			};
			if (worker.state === "installed" && swHost()?.controller != null) {
				setSwUpdated(true);
				return;
			}
			worker.addEventListener("statechange", onStateChange);
			workerListeners.push(() =>
				worker.removeEventListener("statechange", onStateChange),
			);
		};

		const checkForUpdate = () => {
			if (disposed) return;
			void getConfig()
				.then((cfg) => {
					if (disposed) return;
					const seen = cfg.webClientVersion;
					if (typeof seen === "string" && seen.trim() !== "") {
						setServerVersion((prev) => (prev === seen ? prev : seen));
					}
				})
				.catch(() => undefined);
			if (registration !== undefined) {
				void registration.update().catch(() => undefined);
			}
		};

		const onUpdateFound = () => {
			trackWorker(registration?.installing ?? null);
		};
		const onVisible = () => {
			if (document.visibilityState === "visible") checkForUpdate();
		};
		const onOnline = () => checkForUpdate();

		const host = swHost();
		if (host === null) {
			// No usable service workers here (insecure context, old browser,
			// or a partial stub): the version check still runs, the worker
			// path simply never fires.
			checkForUpdate();
		} else {
			void host
				.getRegistration()
				.then((reg) => {
					if (disposed || reg === undefined) return;
					registration = reg;
					if (reg.waiting !== null && host.controller) {
						setSwUpdated(true);
					}
					trackWorker(reg.installing);
					reg.addEventListener("updatefound", onUpdateFound);
					checkForUpdate();
				})
				.catch(() => undefined);
		}
		const timer = setInterval(checkForUpdate, CHECK_INTERVAL_MS);
		document.addEventListener("visibilitychange", onVisible);
		window.addEventListener("online", onOnline);

		return () => {
			disposed = true;
			clearInterval(timer);
			document.removeEventListener("visibilitychange", onVisible);
			window.removeEventListener("online", onOnline);
			registration?.removeEventListener("updatefound", onUpdateFound);
			for (const off of workerListeners) off();
		};
	}, []);

	// The worker already activated with the new assets (see the doc comment),
	// so a reload is the update. No waiting-worker handshake: the shipped SW
	// calls skipWaiting() on install, so `registration.waiting` never exists.
	const applyUpdate = useCallback(() => {
		window.location.reload();
	}, []);

	const dismissUpdate = useCallback(() => {
		const marker =
			serverVersion ?? (swUpdated ? DISMISSED_SW : dismissedRef.current);
		try {
			if (marker !== null) localStorage.setItem(DISMISSED_KEY, marker);
		} catch {
			// Private mode etc: dismissal simply doesn't stick.
		}
		dismissedRef.current = marker;
		setDismissed(marker);
	}, [serverVersion, swUpdated]);

	const clientBuild = parseBuild(APP_VERSION);
	const serverBuild = parseBuild(serverVersion ?? undefined);
	// Both counters must be readable to compare them. A client that cannot
	// name its own build (an older bundle, "dev") is left alone: showing
	// "update available" with no honest numbers reads as nonsense, and the
	// worker path below still catches an actual new bundle.
	const versionBehind =
		clientBuild !== null && serverBuild !== null && serverBuild > clientBuild;
	// A dismissal covers the advertised build; a newer one prompts again.
	// The SW-only marker hides just that prompt: a real version bump
	// overrides it, otherwise one dismissed SW update would silence every
	// future deploy.
	const dismissedVersion = dismissed !== null && dismissed === serverVersion;
	const dismissedSwOnly = dismissed === DISMISSED_SW && !versionBehind;
	const dismissedCurrent = dismissedVersion || dismissedSwOnly;

	return {
		updateAvailable: (versionBehind || swUpdated) && !dismissedCurrent,
		updateReason: versionBehind ? "version" : "worker",
		serverVersion,
		applyUpdate,
		dismissUpdate,
	};
}
