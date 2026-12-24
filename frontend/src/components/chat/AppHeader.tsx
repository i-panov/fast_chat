import { ActionIcon, Group, Loader, Paper, Text, Tooltip } from "@mantine/core";
import { Lock, Menu, Search } from "lucide-react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { requestLocalLock } from "../../e2ee/localLock.ts";
import { useLocalLockState } from "../../hooks/useLocalLockState.ts";
import { useNetworkStatus } from "../../hooks/useNetworkStatus.ts";
import { useSyncStatus } from "../../hooks/useSyncStatus.ts";

const SYNC_SYNCING_KEY = "sync.syncing";
const SYNC_OFFLINE_KEY = "sync.offline";
const SYNC_ERROR_KEY = "sync.error";
const SYNC_ONLINE_KEY = "sync.online";

interface Props {
	accountKey: string;
	onSwitcherToggle: () => void;
	onOpenMessageSearch?: () => void;
}

function Dot({ color, label }: { color: string; label: string }) {
	return (
		<Tooltip label={label} withArrow>
			<span
				role="img"
				aria-label={label}
				style={{
					width: 10,
					height: 10,
					borderRadius: "50%",
					background: color,
					display: "block",
				}}
			/>
		</Tooltip>
	);
}

export function AppHeader({
	accountKey,
	onSwitcherToggle,
	onOpenMessageSearch,
}: Props) {
	const { t } = useTranslation();
	const isOnline = useNetworkStatus();
	const syncState = useSyncStatus();
	const localLock = useLocalLockState(accountKey);

	let indicator: ReactNode;
	if (syncState === "syncing") {
		indicator = (
			<Tooltip label={t(SYNC_SYNCING_KEY)} withArrow>
				<Loader size={14} aria-label={t(SYNC_SYNCING_KEY)} />
			</Tooltip>
		);
	} else if (!isOnline) {
		indicator = (
			<Dot color="var(--mantine-color-red-6)" label={t(SYNC_OFFLINE_KEY)} />
		);
	} else if (syncState === "error") {
		indicator = (
			<Dot color="var(--mantine-color-red-6)" label={t(SYNC_ERROR_KEY)} />
		);
	} else {
		indicator = (
			<Dot color="var(--mantine-color-green-6)" label={t(SYNC_ONLINE_KEY)} />
		);
	}

	return (
		<Paper
			component="header"
			style={{
				borderRadius: 0,
				background: "var(--mantine-color-dark-6)",
				borderBottom: "1px solid var(--mantine-color-dark-4)",
			}}
		>
			<Group px="md" h={48} justify="space-between">
				<ActionIcon
					variant="subtle"
					color="gray"
					size="lg"
					onClick={onSwitcherToggle}
					aria-label={t("accounts.title")}
				>
					<Menu size={18} />
				</ActionIcon>
				<Group gap={4}>
					{localLock.enabled && !localLock.locked && (
						<Tooltip label={t("localLock.lockNow")} withArrow>
							<ActionIcon
								variant="subtle"
								color="gray"
								size="lg"
								onClick={() => requestLocalLock()}
								aria-label={t("localLock.lockNow")}
							>
								<Lock size={18} />
							</ActionIcon>
						</Tooltip>
					)}
					{onOpenMessageSearch !== undefined && (
						<ActionIcon
							variant="subtle"
							color="gray"
							size="lg"
							onClick={onOpenMessageSearch}
							aria-label={t("messageSearch.open")}
						>
							<Search size={18} />
						</ActionIcon>
					)}
					{indicator}
					<Text size="xs" c="dimmed" style={{ whiteSpace: "nowrap" }}>
						{syncState === "syncing"
							? t(SYNC_SYNCING_KEY)
							: isOnline
								? syncState === "error"
									? t(SYNC_ERROR_KEY)
									: t(SYNC_ONLINE_KEY)
								: t(SYNC_OFFLINE_KEY)}
					</Text>
				</Group>
			</Group>
		</Paper>
	);
}
