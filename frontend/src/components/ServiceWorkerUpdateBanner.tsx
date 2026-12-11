import { Button, Group, Paper, Text } from "@mantine/core";
import { useTranslation } from "react-i18next";
import { APP_VERSION } from "../appVersion.ts";
import { useAppUpdate } from "../hooks/useAppUpdate.ts";

/**
 * Fixed bottom banner shown when a newer deployment is available: either
 * the server advertises a newer frontend build than the baked one, or a
 * service worker update finished installing. One tap applies it without
 * desktop-only hard-refresh gestures.
 *
 * The wording follows the reason: version numbers are only printed when the
 * two builds are actually comparable, otherwise "new version, yours v4,
 * server v4" would be nonsense.
 */
export function ServiceWorkerUpdateBanner(): React.ReactNode {
	const { t } = useTranslation();
	const {
		updateAvailable,
		updateReason,
		serverVersion,
		applyUpdate,
		dismissUpdate,
	} = useAppUpdate();

	if (!updateAvailable) return null;

	const message =
		updateReason === "version" && serverVersion !== null
			? t("update.available", {
					server: serverVersion,
					client: APP_VERSION,
				})
			: t("update.availableCached");

	return (
		<Paper
			withBorder
			shadow="md"
			p="xs"
			style={{
				position: "fixed",
				left: 12,
				right: 12,
				bottom: "calc(12px + env(safe-area-inset-bottom))",
				zIndex: 500,
			}}
		>
			<Group justify="space-between" wrap="nowrap" gap="sm">
				<Text size="sm">{message}</Text>
				<Group gap="xs" wrap="nowrap">
					<Button variant="default" size="xs" onClick={dismissUpdate}>
						{t("update.dismiss")}
					</Button>
					<Button size="xs" onClick={applyUpdate}>
						{t("update.apply")}
					</Button>
				</Group>
			</Group>
		</Paper>
	);
}
