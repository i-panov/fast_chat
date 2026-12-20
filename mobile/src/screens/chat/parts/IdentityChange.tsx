import { Ionicons } from "@expo/vector-icons";
import {
	identityFingerprint,
	samePublicKey,
} from "@fastchat/shared/e2ee/crypto";
import { trustSenderIdentity } from "@fastchat/shared/e2ee/identityTrust";
import { getAccountScope } from "@fastchat/shared/e2ee/keyLocks";
import type { Message } from "@fastchat/shared/types/api";
import { useEffect, useState } from "react";
import {
	ActivityIndicator,
	Alert,
	Modal,
	Pressable,
	ScrollView,
	StyleSheet,
	Text,
	View,
} from "react-native";
import { useI18n } from "../../../i18n/store.ts";

export interface IdentityChangeSummary {
	fromId: string;
	nick: string;
	pinnedIdentityKey: string;
	receivedIdentityKeys: string[];
}

export function collectIdentityChanges(
	messages: readonly Message[],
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

function ConfirmModal({
	target,
	onClose,
}: {
	target: ConfirmTarget | null;
	onClose: () => void;
}) {
	const { t } = useI18n();
	const [fingerprints, setFingerprints] = useState<{
		pinned: string;
		received: string[];
	} | null>(null);
	const [busy, setBusy] = useState(false);

	useEffect(() => {
		if (target === null) return;
		let alive = true;
		void Promise.all([
			identityFingerprint(target.pinnedIdentityKey),
			...target.receivedIdentityKeys.map((key) => identityFingerprint(key)),
		])
			.then(([pinned, ...received]) => {
				if (alive && pinned !== undefined)
					setFingerprints({ pinned, received });
			})
			.catch(() => undefined);
		return () => {
			alive = false;
		};
	}, [target]);

	async function confirm(): Promise<void> {
		if (target === null || busy) return;
		let scope: string;
		try {
			scope = getAccountScope();
		} catch {
			onClose();
			return;
		}
		if (scope === "" || scope !== target.scope) {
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
			Alert.alert(t("identityChange.trustFailed"));
		} finally {
			setBusy(false);
		}
	}

	return (
		<Modal
			visible={target !== null}
			transparent
			animationType="fade"
			onRequestClose={() => {
				if (!busy) onClose();
			}}
		>
			<View style={styles.modalBackdrop}>
				<View style={styles.modalCard}>
					<Text style={styles.modalTitle}>
						{t("identityChange.dialogTitle")}
					</Text>
					<Text style={styles.modalBody}>{t("identityChange.dialogBody")}</Text>
					<Text style={styles.fingerprintLabel}>
						{t("identityChange.oldFingerprint")}
					</Text>
					<Text style={styles.fingerprint}>{fingerprints?.pinned ?? "…"}</Text>
					{target?.receivedIdentityKeys.map((key, index) => (
						<View key={key}>
							<Text style={styles.fingerprintLabel}>
								{target.receivedIdentityKeys.length > 1
									? t("identityChange.newFingerprintNumbered", {
											index: index + 1,
										})
									: t("identityChange.newFingerprint")}
							</Text>
							<Text style={styles.fingerprint}>
								{fingerprints?.received[index] ?? "…"}
							</Text>
						</View>
					))}
					<View style={styles.modalActions}>
						<Pressable
							style={styles.cancelButton}
							disabled={busy}
							onPress={onClose}
						>
							<Text style={styles.cancelText}>
								{t("identityChange.cancel")}
							</Text>
						</Pressable>
						<Pressable
							style={styles.trustButton}
							disabled={busy}
							onPress={() => {
								void confirm();
							}}
						>
							{busy ? (
								<ActivityIndicator color="#111" size="small" />
							) : (
								<Text style={styles.trustText}>
									{t("identityChange.trust")}
								</Text>
							)}
						</Pressable>
					</View>
				</View>
			</View>
		</Modal>
	);
}

export function IdentityChangeBanner({
	changes,
}: {
	changes: IdentityChangeSummary[];
}) {
	const { t } = useI18n();
	const [collapsed, setCollapsed] = useState(false);
	const [showAll, setShowAll] = useState(false);
	const [confirming, setConfirming] = useState<ConfirmTarget | null>(null);
	if (changes.length === 0) return null;

	const visible = showAll ? changes : changes.slice(0, MAX_VISIBLE_ROWS);
	const hiddenCount = changes.length - visible.length;

	return (
		<View style={styles.banner}>
			<View style={styles.bannerHeader}>
				<View style={styles.bannerTitleRow}>
					<Ionicons name="warning-outline" size={16} color="#f3b562" />
					<Text style={styles.bannerTitle}>
						{collapsed
							? t("identityChange.collapsed", { count: changes.length })
							: t("identityChange.title")}
					</Text>
				</View>
				<Pressable
					style={styles.toggleButton}
					accessibilityLabel={
						collapsed
							? t("identityChange.expand")
							: t("identityChange.collapse")
					}
					onPress={() => setCollapsed((value) => !value)}
				>
					<Ionicons
						name={collapsed ? "chevron-down" : "chevron-up"}
						size={16}
						color="#f3b562"
					/>
				</Pressable>
			</View>
			{collapsed ? null : (
				<ScrollView style={styles.bannerList}>
					{visible.map((change) => (
						<View key={change.fromId} style={styles.changeRow}>
							<Text style={styles.changeText}>
								{t("identityChange.row", { nick: change.nick })}
							</Text>
							<Pressable
								testID={`identity-confirm-${change.fromId}`}
								style={styles.confirmButton}
								onPress={() => {
									let scope = "";
									try {
										scope = getAccountScope();
									} catch {
										scope = "";
									}
									if (scope !== "") setConfirming({ ...change, scope });
								}}
							>
								<Text style={styles.confirmText}>
									{t("identityChange.confirm")}
								</Text>
							</Pressable>
						</View>
					))}
					{hiddenCount > 0 ? (
						<Pressable
							style={styles.moreButton}
							onPress={() => setShowAll(true)}
						>
							<Text style={styles.confirmText}>
								{t("identityChange.more", { count: hiddenCount })}
							</Text>
						</Pressable>
					) : null}
				</ScrollView>
			)}
			<ConfirmModal target={confirming} onClose={() => setConfirming(null)} />
		</View>
	);
}

export function IdentityChangeNotice({
	nick,
	time,
}: {
	nick: string;
	time: string;
}) {
	const { t } = useI18n();
	return (
		<View style={styles.noticeRow}>
			<Text style={styles.noticeText}>
				{t("message.signingKeyChanged", { nick })} · {time}
			</Text>
		</View>
	);
}

const styles = StyleSheet.create({
	banner: {
		backgroundColor: "#3b321d",
		borderTopWidth: 1,
		borderBottomWidth: 1,
		borderColor: "#5c4a22",
		paddingHorizontal: 12,
		paddingVertical: 6,
		gap: 4,
	},
	bannerHeader: {
		flexDirection: "row",
		alignItems: "center",
		justifyContent: "space-between",
	},
	bannerTitleRow: { flexDirection: "row", alignItems: "center", gap: 6 },
	bannerTitle: { color: "#f3b562", fontSize: 12, fontWeight: "600" },
	toggleButton: { padding: 4 },
	bannerList: { maxHeight: 110 },
	changeRow: {
		flexDirection: "row",
		alignItems: "center",
		justifyContent: "space-between",
		gap: 8,
		paddingVertical: 2,
	},
	changeText: { color: "#f1f3f5", fontSize: 12, flexShrink: 1 },
	confirmButton: {
		backgroundColor: "#f3b562",
		borderRadius: 6,
		paddingHorizontal: 8,
		paddingVertical: 4,
	},
	confirmText: { color: "#1a1b1e", fontSize: 11, fontWeight: "700" },
	moreButton: { paddingVertical: 4 },
	noticeRow: { alignItems: "center", paddingVertical: 4 },
	noticeText: { color: "#9aa5b8", fontSize: 11, textAlign: "center" },
	modalBackdrop: {
		flex: 1,
		backgroundColor: "rgba(0,0,0,0.6)",
		justifyContent: "center",
		padding: 20,
	},
	modalCard: {
		backgroundColor: "#1a1b1e",
		borderRadius: 12,
		padding: 16,
		gap: 8,
	},
	modalTitle: { color: "#f4f6fb", fontSize: 16, fontWeight: "700" },
	modalBody: { color: "#ced4da", fontSize: 13 },
	fingerprintLabel: { color: "#9aa5b8", fontSize: 11, marginTop: 4 },
	fingerprint: { color: "#f4f6fb", fontSize: 12, fontFamily: "monospace" },
	modalActions: {
		flexDirection: "row",
		justifyContent: "flex-end",
		gap: 8,
		marginTop: 8,
	},
	cancelButton: {
		backgroundColor: "#25262b",
		borderRadius: 8,
		paddingHorizontal: 12,
		paddingVertical: 8,
	},
	cancelText: { color: "#ced4da", fontSize: 13 },
	trustButton: {
		backgroundColor: "#f3b562",
		borderRadius: 8,
		paddingHorizontal: 12,
		paddingVertical: 8,
	},
	trustText: { color: "#1a1b1e", fontSize: 13, fontWeight: "700" },
});
