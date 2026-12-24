import { Ionicons } from "@expo/vector-icons";
import { Modal, Pressable, StyleSheet, Text, View } from "react-native";
import { useI18n } from "../../../i18n/store.ts";
import {
	colors,
	fontSizes,
	radii,
	spacing,
	useReducedMotion,
} from "../../../platform/theme.ts";

export type ComposerAttachmentKind = "file" | "photo" | "video" | "audio";

interface AttachMenuItem {
	kind: ComposerAttachmentKind | "camera";
	label: string;
	icon: React.ComponentProps<typeof Ionicons>["name"];
}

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
	const reducedMotion = useReducedMotion();
	const items: AttachMenuItem[] = [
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
			testID="attach-menu-modal"
			visible={visible}
			transparent
			animationType={reducedMotion ? "none" : "slide"}
			onRequestClose={onClose}
			statusBarTranslucent
		>
			<View style={styles.overlay}>
				<Pressable
					style={styles.backdrop}
					accessibilityRole="button"
					accessibilityLabel={t("Close")}
					onPress={onClose}
				/>
				<View
					testID="attach-menu"
					style={styles.sheet}
					accessibilityViewIsModal
				>
					<View style={styles.grabber} />
					<View style={styles.headerRow}>
						<Text style={styles.title}>{t("input.attachFile")}</Text>
						<Pressable
							testID="attach-menu-close"
							style={styles.closeButton}
							hitSlop={8}
							accessibilityRole="button"
							accessibilityLabel={t("Close")}
							onPress={onClose}
						>
							<Ionicons name="close" size={20} color={colors.muted} />
						</Pressable>
					</View>
					<View style={styles.grid}>
						{items.map((item) => (
							<Pressable
								key={item.kind}
								testID={`attach-menu-item-${item.kind}`}
								style={({ pressed }) => [
									styles.item,
									pressed && styles.itemPressed,
								]}
								accessibilityRole="button"
								accessibilityLabel={item.label}
								onPress={() => onPick(item.kind)}
							>
								<View style={styles.itemIcon}>
									<Ionicons name={item.icon} size={22} color={colors.accent} />
								</View>
								<Text style={styles.itemLabel}>{item.label}</Text>
							</Pressable>
						))}
						{onPickLocation !== undefined ? (
							<Pressable
								testID="attach-menu-item-location"
								style={({ pressed }) => [
									styles.item,
									pressed && styles.itemPressed,
								]}
								accessibilityRole="button"
								accessibilityLabel={t("input.menuLocation")}
								onPress={onPickLocation}
							>
								<View style={styles.itemIcon}>
									<Ionicons
										name="location-outline"
										size={22}
										color={colors.accent}
									/>
								</View>
								<Text style={styles.itemLabel}>{t("input.menuLocation")}</Text>
							</Pressable>
						) : null}
					</View>
				</View>
			</View>
		</Modal>
	);
}

const styles = StyleSheet.create({
	overlay: {
		flex: 1,
		justifyContent: "flex-end",
		backgroundColor: colors.overlay,
	},
	backdrop: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0 },
	sheet: {
		backgroundColor: colors.surface,
		borderTopLeftRadius: radii.sheet,
		borderTopRightRadius: radii.sheet,
		borderTopWidth: 1,
		borderColor: colors.border,
		paddingHorizontal: spacing.md,
		paddingTop: spacing.sm,
		paddingBottom: spacing.xl,
		gap: spacing.sm,
	},
	grabber: {
		alignSelf: "center",
		width: 38,
		height: 4,
		borderRadius: radii.pill,
		backgroundColor: colors.border,
	},
	headerRow: {
		flexDirection: "row",
		alignItems: "center",
		justifyContent: "space-between",
		minHeight: 36,
	},
	title: { color: colors.text, fontSize: fontSizes.md, fontWeight: "700" },
	closeButton: {
		width: 40,
		height: 40,
		borderRadius: radii.pill,
		alignItems: "center",
		justifyContent: "center",
		backgroundColor: colors.surfaceRaised,
	},
	grid: { flexDirection: "row", flexWrap: "wrap", gap: spacing.sm },
	item: {
		flexBasis: "47%",
		flexGrow: 1,
		minHeight: 84,
		backgroundColor: colors.surfaceRaised,
		borderRadius: radii.lg,
		borderWidth: 1,
		borderColor: colors.border,
		alignItems: "center",
		justifyContent: "center",
		gap: spacing.sm,
		paddingHorizontal: spacing.sm,
		paddingVertical: spacing.md,
	},
	itemPressed: { backgroundColor: colors.input, borderColor: colors.accent },
	itemIcon: {
		width: 40,
		height: 40,
		borderRadius: radii.pill,
		backgroundColor: "rgba(122,162,255,0.14)",
		alignItems: "center",
		justifyContent: "center",
	},
	itemLabel: {
		color: colors.text,
		fontSize: fontSizes.sm,
		fontWeight: "600",
		textAlign: "center",
	},
});
