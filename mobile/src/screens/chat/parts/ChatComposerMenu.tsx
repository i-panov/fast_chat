import { Ionicons } from "@expo/vector-icons";
import { Modal, Pressable, StyleSheet, Text, View } from "react-native";
import { useI18n } from "../../../i18n/store.ts";

export type ComposerAttachmentKind = "file" | "photo" | "video" | "audio";

export function AttachMenu({
	visible,
	onClose,
	onPick,
	onPickLocation,
	onOpenCamera,
}: {
	visible: boolean;
	onClose: () => void;
	onPick: (kind: ComposerAttachmentKind | "camera") => void;
	onPickLocation?: () => void;
	onOpenCamera?: () => void;
}) {
	const { t } = useI18n();
	const items: Array<{
		kind: ComposerAttachmentKind | "camera";
		label: string;
		icon: React.ComponentProps<typeof Ionicons>["name"];
	}> = [
		{ kind: "file", label: t("input.menuFile"), icon: "document-text-outline" },
		{ kind: "photo", label: t("input.attachPhoto"), icon: "image-outline" },
		{ kind: "video", label: t("input.attachVideo"), icon: "videocam-outline" },
		{
			kind: "audio",
			label: t("input.attachAudio"),
			icon: "musical-notes-outline",
		},
	];
	if (onOpenCamera !== undefined) {
		items.push({ kind: "camera", label: t("Camera"), icon: "camera-outline" });
	}
	return (
		<Modal
			visible={visible}
			transparent
			animationType="fade"
			onRequestClose={onClose}
		>
			<Pressable style={styles.menuBackdrop} onPress={onClose}>
				<View style={styles.menu}>
					{items.map((item) => (
						<Pressable
							key={item.kind}
							style={styles.menuItem}
							onPress={() => onPick(item.kind)}
						>
							<Ionicons name={item.icon} size={20} color="#ced4da" />
							<Text style={styles.menuText}>{item.label}</Text>
						</Pressable>
					))}
					{onPickLocation !== undefined ? (
						<Pressable style={styles.menuItem} onPress={onPickLocation}>
							<Ionicons name="location-outline" size={20} color="#ced4da" />
							<Text style={styles.menuText}>{t("input.menuLocation")}</Text>
						</Pressable>
					) : null}
				</View>
			</Pressable>
		</Modal>
	);
}

const styles = StyleSheet.create({
	menuBackdrop: {
		flex: 1,
		backgroundColor: "rgba(0,0,0,0.35)",
		justifyContent: "flex-end",
		paddingBottom: 72,
		paddingLeft: 12,
	},
	menu: {
		backgroundColor: "#25262b",
		borderRadius: 10,
		paddingVertical: 6,
		alignSelf: "flex-start",
		minWidth: 190,
		shadowColor: "#000",
		shadowOpacity: 0.4,
		shadowRadius: 12,
		shadowOffset: { width: 0, height: 4 },
		elevation: 8,
	},
	menuItem: {
		flexDirection: "row",
		alignItems: "center",
		gap: 12,
		paddingHorizontal: 14,
		paddingVertical: 11,
	},
	menuText: { color: "#f1f3f5", fontSize: 14 },
});
