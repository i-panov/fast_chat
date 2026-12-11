import { Text } from "@mantine/core";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { getConfig } from "../api.ts";
import { APP_COMMIT, APP_VERSION } from "../appVersion.ts";

function shortCommit(commit: string): string {
	return commit === "dev" ? "dev" : commit.slice(0, 7);
}

/**
 * Always-visible build identity at the bottom of the sidebar: which client
 * build is running and which server build it talks to. Fetched from the
 * public /api/config on mount and re-fetched when the tab becomes visible,
 * so an open tab does not keep showing a stale server number after a
 * deploy. No login required — the point is diagnosing "is my fix deployed
 * yet" without opening any menu.
 */
export function VersionFooter(): React.ReactNode {
	const { t } = useTranslation();
	const [serverBuild, setServerBuild] = useState<string | null>(null);

	useEffect(() => {
		let disposed = false;
		const load = () => {
			getConfig()
				.then((cfg) => {
					if (disposed) return;
					const v = cfg.buildNumber;
					if (typeof v === "string" && v.trim() !== "") {
						setServerBuild(v);
					}
				})
				.catch(() => undefined);
		};
		const onVisible = () => {
			if (document.visibilityState === "visible") load();
		};
		load();
		document.addEventListener("visibilitychange", onVisible);
		return () => {
			disposed = true;
			document.removeEventListener("visibilitychange", onVisible);
		};
	}, []);

	return (
		<Text size="xs" c="dimmed" ta="center" style={{ padding: "6px 0 2px" }}>
			{t("version.footer", {
				client: APP_VERSION,
				commit: shortCommit(APP_COMMIT),
				server: serverBuild ?? "?",
			})}
		</Text>
	);
}
