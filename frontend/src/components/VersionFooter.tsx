import { Text } from "@mantine/core";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { getConfig } from "../api.ts";
import { APP_COMMIT, APP_VERSION } from "../appVersion.ts";

/**
 * Always-visible build identity at the bottom of the sidebar: which client
 * build is running and which server build it talks to. Served from the
 * public /api/config on mount (and refreshed with the same cadence as the
 * update check), no login required — the point is diagnosing "is my fix
 * deployed yet" without opening any menu.
 */
export function VersionFooter(): React.ReactNode {
	const { t } = useTranslation();
	const [serverBuild, setServerBuild] = useState<string | null>(null);

	useEffect(() => {
		const ctrl = new AbortController();
		getConfig(ctrl.signal)
			.then((cfg) => {
				if (ctrl.signal.aborted) return;
				const v = cfg.buildNumber;
				setServerBuild(typeof v === "string" && v !== "" ? v : null);
			})
			.catch(() => undefined);
		return () => ctrl.abort();
	}, []);

	return (
		<Text size="xs" c="dimmed" ta="center" style={{ padding: "6px 0 2px" }}>
			{t("version.footer", {
				client: APP_VERSION,
				clientCommit: APP_COMMIT === "dev" ? "dev" : APP_COMMIT.slice(0, 7),
				server: serverBuild ?? "?",
			})}
		</Text>
	);
}
