import {
	adminDeletePeerKey,
	adminGetFederationPolicy,
	adminListFederationPeers,
	adminListPeerKeys,
	adminRotatePeerKey,
	adminSetFederationPolicy,
	type FederationPolicy,
	type PeerKey,
} from "@fastchat/shared/api/admin";
import { useCallback, useEffect, useState } from "react";
import {
	ActivityIndicator,
	Alert,
	Pressable,
	ScrollView,
	StyleSheet,
	Text,
	TextInput,
	View,
} from "react-native";
import { useI18n } from "../../i18n/store.ts";

const MODES: FederationPolicy["mode"][] = ["open", "allowlist", "blocklist"];
const DELETE_KEY_LABEL = "Delete key";

// eslint-disable-next-line max-lines-per-function -- screen composes multiple sections and callbacks.
export function AdminFederation({ token }: { token: string }) {
	const { t } = useI18n();
	const [policy, setPolicy] = useState<FederationPolicy>({
		mode: "open",
		allowlist: "",
		blocklist: "",
	});
	const [peers, setPeers] = useState<string[]>([]);
	const [keys, setKeys] = useState<PeerKey[]>([]);
	const [loading, setLoading] = useState(true);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [notice, setNotice] = useState<string | null>(null);
	const [rotateDomain, setRotateDomain] = useState<string | null>(null);
	const [rotateKey, setRotateKey] = useState("");

	const load = useCallback(async () => {
		setLoading(true);
		setError(null);
		try {
			const [policyResult, peersResult, keysResult] = await Promise.all([
				adminGetFederationPolicy(token),
				adminListFederationPeers(token),
				adminListPeerKeys(token),
			]);
			setPolicy(policyResult.policy);
			setPeers(peersResult.peers);
			setKeys(keysResult.keys);
		} catch (err) {
			setError(
				err instanceof Error ? err.message : t("Could not load federation"),
			);
		} finally {
			setLoading(false);
		}
	}, [t, token]);

	useEffect(() => {
		void load();
	}, [load]);

	async function savePolicy(): Promise<void> {
		setBusy(true);
		setError(null);
		setNotice(null);
		try {
			await adminSetFederationPolicy(token, policy);
			setNotice(t("Federation policy saved"));
		} catch (err) {
			setError(err instanceof Error ? err.message : t("Save failed"));
		} finally {
			setBusy(false);
		}
	}

	async function deleteKey(key: PeerKey): Promise<void> {
		setBusy(true);
		setError(null);
		try {
			await adminDeletePeerKey(token, key.domain);
			setKeys((current) =>
				current.filter((item) => item.domain !== key.domain),
			);
		} catch (err) {
			setError(err instanceof Error ? err.message : t("Delete failed"));
		} finally {
			setBusy(false);
		}
	}

	async function rotatePeerKey(domain: string): Promise<void> {
		const nextKey = rotateKey.trim();
		if (nextKey === "") return;
		setBusy(true);
		setError(null);
		try {
			await adminRotatePeerKey(token, domain, nextKey);
			setRotateDomain(null);
			setRotateKey("");
			await load();
			setNotice(t("Federation policy saved"));
		} catch (err) {
			setError(err instanceof Error ? err.message : t("Save failed"));
		} finally {
			setBusy(false);
		}
	}

	return (
		<ScrollView style={styles.root} contentContainerStyle={styles.content}>
			{loading ? <ActivityIndicator color="#7aa2ff" /> : null}
			<Text style={styles.section}>{t("Policy mode")}</Text>
			<View style={styles.modeRow}>
				{MODES.map((mode) => (
					<Pressable
						key={mode}
						style={[
							styles.modeButton,
							policy.mode === mode && styles.modeActive,
						]}
						onPress={() => setPolicy({ ...policy, mode })}
					>
						<Text style={styles.buttonText}>{t(mode)}</Text>
					</Pressable>
				))}
			</View>
			<TextInput
				style={styles.input}
				placeholder={t("Allowlist (comma separated)")}
				placeholderTextColor="#6b7280"
				value={policy.allowlist}
				onChangeText={(allowlist) => setPolicy({ ...policy, allowlist })}
			/>
			<TextInput
				style={styles.input}
				placeholder={t("Blocklist (comma separated)")}
				placeholderTextColor="#6b7280"
				value={policy.blocklist}
				onChangeText={(blocklist) => setPolicy({ ...policy, blocklist })}
			/>
			<Pressable
				style={styles.primaryButton}
				disabled={busy}
				onPress={() => {
					void savePolicy();
				}}
			>
				<Text style={styles.primaryButtonText}>{t("Save policy")}</Text>
			</Pressable>
			<Text style={styles.section}>
				{t("Peers ({{count}})", { count: peers.length })}
			</Text>
			{peers.map((peer) => (
				<Text key={peer} style={styles.meta}>
					{peer}
				</Text>
			))}
			<Text style={styles.section}>
				{t("Pinned peer keys ({{count}})", { count: keys.length })}
			</Text>
			{keys.map((key) => (
				<View key={key.domain} style={styles.keyRow}>
					<Text style={styles.title}>{key.domain}</Text>
					<Text style={styles.mono} numberOfLines={1}>
						{key.publicKey}
					</Text>
					<View style={styles.keyActions}>
						<Pressable
							testID={`admin-peer-key-rotate-${key.domain}`}
							style={styles.smallButton}
							disabled={busy}
							onPress={() => {
								setRotateDomain(key.domain);
								setRotateKey("");
								setError(null);
							}}
						>
							<Text style={styles.link}>{t("admin.peerKeyRotate")}</Text>
						</Pressable>
						<Pressable
							style={styles.smallButton}
							disabled={busy}
							onPress={() => {
								Alert.alert(
									t(DELETE_KEY_LABEL),
									t("Delete pinned key for {{domain}}?", {
										domain: key.domain,
									}),
									[
										{ text: t("Cancel"), style: "cancel" },
										{
											text: t(DELETE_KEY_LABEL),
											style: "destructive",
											onPress: () => {
												void deleteKey(key);
											},
										},
									],
								);
							}}
						>
							<Text style={styles.removeText}>{t(DELETE_KEY_LABEL)}</Text>
						</Pressable>
					</View>
					{rotateDomain === key.domain ? (
						<View style={styles.rotateBox}>
							<TextInput
								testID="admin-peer-key-input"
								style={styles.input}
								multiline
								placeholder={t("admin.peerKeyRotatePrompt")}
								placeholderTextColor="#6b7280"
								value={rotateKey}
								onChangeText={setRotateKey}
								editable={!busy}
							/>
							<View style={styles.keyActions}>
								<Pressable
									testID="admin-peer-key-save"
									style={styles.primarySmall}
									disabled={busy || rotateKey.trim() === ""}
									onPress={() => {
										void rotatePeerKey(key.domain);
									}}
								>
									<Text style={styles.primaryButtonText}>{t("Save")}</Text>
								</Pressable>
								<Pressable
									style={styles.smallButton}
									disabled={busy}
									onPress={() => setRotateDomain(null)}
								>
									<Text style={styles.buttonText}>{t("Cancel")}</Text>
								</Pressable>
							</View>
						</View>
					) : null}
				</View>
			))}
			{error !== null ? <Text style={styles.error}>{error}</Text> : null}
			{notice !== null ? <Text style={styles.notice}>{notice}</Text> : null}
		</ScrollView>
	);
}

const styles = StyleSheet.create({
	root: { flex: 1 },
	content: { padding: 12, gap: 8, paddingBottom: 30 },
	section: { color: "#f4f6fb", fontSize: 15, fontWeight: "700", marginTop: 6 },
	modeRow: { flexDirection: "row", gap: 8 },
	modeButton: {
		flex: 1,
		backgroundColor: "#1a1d24",
		borderRadius: 8,
		paddingVertical: 9,
		alignItems: "center",
	},
	modeActive: { backgroundColor: "#2b4f8b" },
	input: {
		backgroundColor: "#1a1d24",
		color: "#f4f6fb",
		borderRadius: 10,
		paddingHorizontal: 12,
		paddingVertical: 10,
		fontSize: 14,
	},
	primaryButton: {
		backgroundColor: "#3b82f6",
		borderRadius: 10,
		paddingVertical: 11,
		alignItems: "center",
	},
	primaryButtonText: { color: "#fff", fontSize: 14, fontWeight: "600" },
	buttonText: { color: "#cdd5e4", fontSize: 12, fontWeight: "600" },
	keyRow: {
		backgroundColor: "#1a1d24",
		borderRadius: 10,
		padding: 10,
		gap: 4,
	},
	title: { color: "#f4f6fb", fontSize: 13, fontWeight: "600" },
	meta: { color: "#8f98ab", fontSize: 12 },
	mono: { color: "#b9c6de", fontSize: 11, fontFamily: "monospace" },
	smallButton: { alignSelf: "flex-start", paddingVertical: 4 },
	keyActions: { flexDirection: "row", gap: 12, alignItems: "center" },
	rotateBox: { gap: 6, marginTop: 6 },
	primarySmall: {
		backgroundColor: "#3b82f6",
		borderRadius: 8,
		paddingHorizontal: 10,
		paddingVertical: 6,
	},
	link: { color: "#9fc0ff", fontSize: 12, fontWeight: "600" },
	removeText: { color: "#ff8a8a", fontSize: 12, fontWeight: "600" },
	error: { color: "#ff8a8a", fontSize: 12 },
	notice: { color: "#8fd19e", fontSize: 12 },
});
