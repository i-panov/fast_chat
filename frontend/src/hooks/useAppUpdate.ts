import { useCallback, useEffect, useState } from "react";
import { getConfig } from "../api.ts";
import { APP_VERSION } from "../appVersion.ts";

const DISMISSED_KEY = "update.dismissedWebClient";
const CHECK_INTERVAL_MS = 30 * 60 * 1000;
const RELOAD_FALLBACK_MS = 3000;

type SWHost = Pick<
	ServiceWorkerContainer,
	"getRegistration" | "controller" | "addEventListener" | "removeEventListener"
>;

// Feature-detect the service worker API surface we actually use: some
// environments expose `navigator.serviceWorker` without the full API, and
// calling a missing method throws instead of degrading gracefully.
function swHost(): SWHost | null {
	if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) {
		return null;
	}
	const host = navigator.serviceWorker as Partial<SWHost> | undefined;
	if (host === undefined || typeof host.getRegistration !== "function") {
		return null;
	}
	return host as SWHost;
}

function parseBuild(value: string | undefined): number | null {
	if (value === undefined) return null;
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
 *   30 minutes, and on visibility/online transitions. A dismissed version
 *   stays dismissed until the server advertises a newer one;
 * - service worker update: an `updatefound` worker that reaches "installed"
 *   while this page is controlled means fresh assets are cached.
 *
 * `applyUpdate` nudges the waiting worker via SKIP_WAITING and reloads once
 * the new worker takes control (fallback: timed reload), so mobile users
 * never need desktop-only hard-refresh gestures.
 */
export function useAppUpdate(): {
	updateAvailable: boolean;
	serverVersion: string | null;
	applyUpdate: () => void;
	dismissUpdate: () => void;
} {
	const [serverVersion, setServerVersion] = useState<string | null>(null);
	const [swUpdated, setSwUpdated] = useState(false);
	const [dismissed, setDismissed] = useState<string | null>(null);

	useEffect(() => {
		setDismissed(readDismissed());
		let disposed = false;
		let registration: ServiceWorkerRegistration | undefined;

		const trackWorker = (worker: ServiceWorker | null | undefined) => {
			if (worker === null || worker === undefined || disposed) return;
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
		};

		const checkForUpdate = () => {
			if (disposed) return;
			void getConfig()
				.then((cfg) => {
					if (disposed) return;
					if (typeof cfg.webClientVersion === "string") {
						const seen = cfg.webClientVersion;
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
			void host.getRegistration().then((reg) => {
				if (disposed || reg === undefined) return;
				registration = reg;
				if (reg.waiting !== null && host.controller) {
					setSwUpdated(true);
				}
				trackWorker(reg.installing);
				reg.addEventListener("updatefound", onUpdateFound);
				checkForUpdate();
			});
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
		};
	}, []);

	const applyUpdate = useCallback(() => {
		let done = false;
		const reloadOnce = () => {
			if (done) return;
			done = true;
			window.location.reload();
		};
		const host = swHost();
		if (host === null) {
			reloadOnce();
			return;
		}
		host.addEventListener("controllerchange", reloadOnce, { once: true });
		void host
			.getRegistration()
			.then((reg) => reg?.waiting?.postMessage({ type: "SKIP_WAITING" }))
			.catch(() => undefined)
			.finally(() => {
				setTimeout(reloadOnce, RELOAD_FALLBACK_MS);
			});
	}, []);

	const dismissUpdate = useCallback(() => {
		try {
			if (serverVersion !== null) {
				localStorage.setItem(DISMISSED_KEY, serverVersion);
			}
		} catch {
			// Private mode etc: dismissal simply doesn't stick.
		}
		setDismissed(serverVersion);
	}, [serverVersion]);

	const clientBuild = parseBuild(APP_VERSION);
	const serverBuild = parseBuild(serverVersion ?? undefined);
	const versionBehind =
		clientBuild !== null && serverBuild !== null && serverBuild > clientBuild;
	// A dismissed version stays dismissed, including one that arrived via
	// the service-worker path.
	const dismissedCurrent = dismissed !== null && dismissed === serverVersion;

	return {
		updateAvailable: (versionBehind || swUpdated) && !dismissedCurrent,
		serverVersion,
		applyUpdate,
		dismissUpdate,
	};
}
