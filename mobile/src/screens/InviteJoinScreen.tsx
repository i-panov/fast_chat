import { joinInvite, previewInvite } from "@fastchat/shared/api";
import type { InvitePreview } from "@fastchat/shared/types/api";
import { useEffect, useState } from "react";
import {
	ActivityIndicator,
	Pressable,
	ScrollView,
	StyleSheet,
	Text,
	View,
} from "react-native";
import { useI18n } from "../i18n/store.ts";
import type { MobilePlatform } from "../platform/runtime.ts";

interface InviteJoinScreenProps {
	platform: MobilePlatform;
	authToken: string;
	inviteToken: string;
	onCancel: () => void;
	onJoined: (chatId: string) => void;
}

export function InviteJoinScreen({
	platform,
	authToken,
	inviteToken,
	onCancel,
	onJoined,
}: InviteJoinScreenProps) {
	const { t } = useI18n();
	const [preview, setPreview] = useState<InvitePreview | null>(null);
	const [loading, setLoading] = useState(true);
	const [joining, setJoining] = useState(false);
	const [error, setError] = useState<string | null>(null);

	useEffect(() => {
		let alive = true;
		setLoading(true);
		void previewInvite(inviteToken)
			.then((response) => {
				if (alive) setPreview(response.preview);
			})
			.catch((err: unknown) => {
				if (alive) {
					setError(err instanceof Error ? err.message : t("Invite not found"));
				}
			})
			.finally(() => {
				if (alive) setLoading(false);
			});
		return () => {
			alive = false;
		};
	}, [inviteToken, t]);

	async function join(): Promise<void> {
		if (joining || preview === null) return;
		setJoining(true);
		setError(null);
		try {
			const { chat } = await joinInvite(inviteToken, authToken);
			await platform.storage.chats.upsert(chat);
			onJoined(chat.id);
		} catch (err) {
			setError(err instanceof Error ? err.message : t("Could not join invite"));
		} finally {
			setJoining(false);
		}
	}

	return (
		<ScrollView style={styles.root} contentContainerStyle={styles.content}>
			<View style={styles.card}>
				{loading ? (
					<ActivityIndicator color="#7aa2ff" />
				) : (
					<>
						<Text style={styles.title}>{preview?.name ?? "Invite"}</Text>
						{preview?.description !== undefined &&
						preview.description !== "" ? (
							<Text style={styles.hint}>{preview.description}</Text>
						) : null}
						{preview !== null ? (
							<Text style={styles.meta}>{preview.memberCount} subscribers</Text>
						) : null}
						<Pressable
							style={styles.primaryButton}
							disabled={joining || preview === null}
							onPress={() => {
								void join();
							}}
						>
							{joining ? (
								<ActivityIndicator color="#fff" />
							) : (
								<Text style={styles.primaryButtonText}>{t("Join")}</Text>
							)}
						</Pressable>
					</>
				)}
				{error !== null ? <Text style={styles.error}>{error}</Text> : null}
				<Pressable style={styles.secondaryButton} onPress={onCancel}>
					<Text style={styles.secondaryButtonText}>{t("Cancel")}</Text>
				</Pressable>
			</View>
		</ScrollView>
	);
}

const styles = StyleSheet.create({
	root: { flex: 1, backgroundColor: "#0f1115" },
	content: { flexGrow: 1, justifyContent: "center", padding: 20 },
	card: {
		backgroundColor: "#1a1d24",
		borderRadius: 16,
		padding: 22,
		gap: 12,
	},
	title: { color: "#f4f6fb", fontSize: 22, fontWeight: "700" },
	hint: { color: "#aeb6c8", fontSize: 14 },
	meta: { color: "#8f98ab", fontSize: 12 },
	primaryButton: {
		backgroundColor: "#3b82f6",
		borderRadius: 10,
		paddingVertical: 13,
		alignItems: "center",
	},
	primaryButtonText: { color: "#fff", fontSize: 15, fontWeight: "600" },
	secondaryButton: {
		backgroundColor: "#1f2430",
		borderRadius: 10,
		paddingVertical: 11,
		alignItems: "center",
	},
	secondaryButtonText: { color: "#cdd5e4", fontSize: 14, fontWeight: "600" },
	error: { color: "#ff8a8a", fontSize: 13, textAlign: "center" },
});
