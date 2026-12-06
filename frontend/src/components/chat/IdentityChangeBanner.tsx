import {
	ActionIcon,
	Alert,
	Box,
	Button,
	Group,
	Modal,
	Paper,
	Stack,
	Text,
} from "@mantine/core";
import { ChevronDown, ChevronUp, ShieldAlert } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { identityFingerprint, samePublicKey } from "../../e2ee/crypto.ts";
import { trustSenderIdentity } from "../../e2ee/identityTrust.ts";
import { getAccountScope } from "../../e2ee/keys.ts";
import type { Message } from "../../types/api.ts";
import { emitNotification } from "../../utils/notify.ts";

export interface IdentityChangeSummary {
	fromId: string;
	nick: string;
	pinnedIdentityKey: string;
	receivedIdentityKeys: string[];
}

function summaryKey(summary: IdentityChangeSummary): string {
	return `${summary.fromId}|${summary.pinnedIdentityKey}|${summary.receivedIdentityKeys.join(",")}`;
}

// collectIdentityChanges groups the identity-changed messages of the open chat
// by sender. One sender can have more than one pending replacement when the key
// changed again before the user confirmed the previous one; the dialog shows
// every pending key and one confirmation accepts them all.
export function collectIdentityChanges(
	messages: Message[],
): IdentityChangeSummary[] {
	const bySender = new Map<string, IdentityChangeSummary>();
	for (const message of messages) {
		if (message.undecryptableReason !== "identity-changed") continue;
		const change = message.identityChange;
		if (change === undefined || change.own) continue;
		const existing = bySender.get(change.fromId);
		if (existing === undefined) {
			bySender.set(change.fromId, {
				fromId: change.fromId,
				nick: message.fromNick === "" ? change.fromId : message.fromNick,
				pinnedIdentityKey: change.pinnedIdentityKey,
				receivedIdentityKeys: [change.receivedIdentityKey],
			});
			continue;
		}
		if (existing.pinnedIdentityKey === "" && change.pinnedIdentityKey !== "") {
			existing.pinnedIdentityKey = change.pinnedIdentityKey;
		}
		if (
			!existing.receivedIdentityKeys.some((key) =>
				samePublicKey(key, change.receivedIdentityKey),
			)
		) {
			existing.receivedIdentityKeys.push(change.receivedIdentityKey);
		}
	}
	return [...bySender.values()];
}

const MAX_VISIBLE_ROWS = 2;

interface ConfirmTarget extends IdentityChangeSummary {
	scope: string;
}

interface Fingerprints {
	pinned: string;
	received: string[];
}

function IdentityConfirmModal({
	target,
	onClose,
}: {
	target: ConfirmTarget | null;
	onClose: () => void;
}) {
	const { t } = useTranslation();
	const [fingerprints, setFingerprints] = useState<Fingerprints | null>(null);
	const [busy, setBusy] = useState(false);

	useEffect(() => {
		if (target === null) return;
		let alive = true;
		void Promise.all([
			identityFingerprint(target.pinnedIdentityKey),
			...target.receivedIdentityKeys.map((key) => identityFingerprint(key)),
		])
			.then(([pinned, ...received]) => {
				if (alive) setFingerprints({ pinned, received });
			})
			.catch(() => {
				// Missing or malformed key: keep the placeholder instead of
				// blocking the dialog on a fingerprint that cannot be compared.
			});
		return () => {
			alive = false;
		};
	}, [target]);

	async function confirmIdentity() {
		if (target === null || busy) return;
		let scope: string;
		try {
			scope = getAccountScope();
		} catch {
			onClose();
			return;
		}
		if (scope === "" || scope !== target.scope) {
			// The account changed while the dialog was open: the pins would land
			// in another account's store, so drop the stale confirmation.
			onClose();
			return;
		}
		setBusy(true);
		try {
			await trustSenderIdentity(
				target.scope,
				target.fromId,
				target.receivedIdentityKeys,
				target.pinnedIdentityKey,
			);
			onClose();
		} catch {
			emitNotification(t("identityChange.trustFailed"));
		} finally {
			setBusy(false);
		}
	}

	return (
		<Modal
			opened={target !== null}
			onClose={() => {
				if (!busy) onClose();
			}}
			title={t("identityChange.dialogTitle")}
			size="sm"
			centered
		>
			<Stack gap="md">
				<Alert color="yellow" variant="light">
					{t("identityChange.dialogBody")}
				</Alert>
				<Box>
					<Text size="xs" c="dimmed">
						{t("identityChange.oldFingerprint")}
					</Text>
					<Text size="sm" ff="monospace">
						{fingerprints?.pinned ?? "…"}
					</Text>
				</Box>
				{(fingerprints?.received ?? target?.receivedIdentityKeys ?? []).map(
					(key, index) => (
						<Box key={key}>
							<Text size="xs" c="dimmed">
								{target !== null && target.receivedIdentityKeys.length > 1
									? t("identityChange.newFingerprintNumbered", {
											index: index + 1,
										})
									: t("identityChange.newFingerprint")}
							</Text>
							<Text size="sm" ff="monospace">
								{fingerprints?.received[index] ?? "…"}
							</Text>
						</Box>
					),
				)}
				<Group justify="flex-end" gap="xs">
					<Button variant="default" disabled={busy} onClick={onClose}>
						{t("identityChange.cancel")}
					</Button>
					<Button
						color="yellow"
						loading={busy}
						onClick={() => {
							void confirmIdentity();
						}}
					>
						{t("identityChange.trust")}
					</Button>
				</Group>
			</Stack>
		</Modal>
	);
}

interface Props {
	changes: IdentityChangeSummary[];
	hidden?: boolean;
}

export function IdentityChangeBanner({ changes, hidden = false }: Props) {
	const { t } = useTranslation();
	const [collapsed, setCollapsed] = useState(false);
	const [showAll, setShowAll] = useState(false);
	const [confirming, setConfirming] = useState<ConfirmTarget | null>(null);

	const visible = showAll ? changes : changes.slice(0, MAX_VISIBLE_ROWS);
	const hiddenCount = changes.length - visible.length;
	// Closing the banner (changes resolved in another tab, account switch) must
	// not leave a stale target that reopens the dialog on the next change.
	const confirmingKey = confirming === null ? null : summaryKey(confirming);
	const activeTarget =
		confirming !== null &&
		confirmingKey !== null &&
		changes.some((change) => summaryKey(change) === confirmingKey)
			? confirming
			: null;

	function openConfirm(change: IdentityChangeSummary) {
		const scope = getAccountScope();
		if (scope !== "") setConfirming({ ...change, scope });
	}

	if (hidden || changes.length === 0) return null;

	return (
		<>
			<Paper
				withBorder
				px="sm"
				py="xs"
				mx="md"
				my="xs"
				role="status"
				aria-live="polite"
				style={{
					borderColor: "var(--mantine-color-yellow-6)",
					background: "var(--mantine-color-yellow-0)",
				}}
			>
				{collapsed ? (
					<Group justify="space-between" gap="xs" wrap="nowrap">
						<Group gap={6} wrap="nowrap">
							<ShieldAlert
								size={16}
								color="var(--mantine-color-yellow-8)"
								aria-hidden
							/>
							<Text size="sm">
								{t("identityChange.collapsed", { count: changes.length })}
							</Text>
						</Group>
						<ActionIcon
							variant="subtle"
							color="yellow"
							size="sm"
							aria-expanded={false}
							onClick={() => setCollapsed(false)}
							aria-label={t("identityChange.expand")}
						>
							<ChevronDown size={16} />
						</ActionIcon>
					</Group>
				) : (
					<Stack gap={6}>
						<Group justify="space-between" gap="xs" wrap="nowrap">
							<Group gap={6} wrap="nowrap">
								<ShieldAlert
									size={16}
									color="var(--mantine-color-yellow-8)"
									aria-hidden
								/>
								<Text size="sm" fw={600}>
									{t("identityChange.title")}
								</Text>
							</Group>
							<ActionIcon
								variant="subtle"
								color="yellow"
								size="sm"
								aria-expanded
								onClick={() => setCollapsed(true)}
								aria-label={t("identityChange.collapse")}
							>
								<ChevronUp size={16} />
							</ActionIcon>
						</Group>
						{visible.map((change) => (
							<Group
								key={change.fromId}
								justify="space-between"
								gap="xs"
								wrap="nowrap"
							>
								<Text size="sm">
									{t("identityChange.row", { nick: change.nick })}
								</Text>
								<Button
									size="compact-xs"
									variant="light"
									color="yellow"
									onClick={() => openConfirm(change)}
								>
									{t("identityChange.confirm")}
								</Button>
							</Group>
						))}
						{hiddenCount > 0 && (
							<Button
								variant="subtle"
								color="yellow"
								size="compact-xs"
								onClick={() => setShowAll(true)}
							>
								{t("identityChange.more", { count: hiddenCount })}
							</Button>
						)}
					</Stack>
				)}
			</Paper>
			<IdentityConfirmModal
				key={activeTarget === null ? "closed" : summaryKey(activeTarget)}
				target={activeTarget}
				onClose={() => setConfirming(null)}
			/>
		</>
	);
}
