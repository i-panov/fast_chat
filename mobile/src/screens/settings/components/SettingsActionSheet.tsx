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
import type { SettingsIcon } from "./SettingsList.tsx";

export interface SettingsActionOption {
	id: string;
	label: string;
	icon: SettingsIcon;
	destructive?: boolean;
	selected?: boolean;
	disabled?: boolean;
	onPress: () => void;
}

interface SettingsActionSheetProps {
	visible: boolean;
	title: string;
	options: SettingsActionOption[];
	onClose: () => void;
}

export function SettingsActionSheet({
	visible,
	title,
	options,
	onClose,
}: SettingsActionSheetProps) {
	const { t } = useI18n();
	const reducedMotion = useReducedMotion();
	if (!visible) return null;
	return (
		<Modal
			testID="settings-action-sheet-modal"
			visible
			transparent
			animationType={reducedMotion ? "none" : "fade"}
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
					testID="settings-action-sheet"
					style={styles.sheet}
					accessibilityViewIsModal
				>
					<View style={styles.grabber} />
					<View style={styles.header}>
						<Text style={styles.title} numberOfLines={1}>
							{title}
						</Text>
						<Pressable
							testID="settings-action-close"
							style={styles.closeButton}
							hitSlop={8}
							accessibilityRole="button"
							accessibilityLabel={t("Close")}
							onPress={onClose}
						>
							<Ionicons name="close" size={18} color={colors.muted} />
						</Pressable>
					</View>
					<View style={styles.options}>
						{options.map((option) => (
							<Pressable
								key={option.id}
								testID={`settings-action-${option.id}`}
								style={({ pressed }) => [
									styles.option,
									option.disabled === true ? styles.optionDisabled : null,
									pressed && option.disabled !== true
										? styles.optionPressed
										: null,
								]}
								disabled={option.disabled}
								accessibilityRole="button"
								accessibilityLabel={option.label}
								onPress={option.onPress}
							>
								<View
									style={[
										styles.optionIcon,
										option.destructive === true
											? styles.optionIconDanger
											: null,
									]}
								>
									<Ionicons
										name={option.icon}
										size={19}
										color={
											option.destructive === true
												? colors.dangerSoft
												: colors.accent
										}
									/>
								</View>
								<Text
									style={[
										styles.optionLabel,
										option.destructive === true
											? styles.optionLabelDanger
											: null,
									]}
									numberOfLines={1}
								>
									{option.label}
								</Text>
								{option.selected === true ? (
									<Ionicons name="checkmark" size={20} color={colors.accent} />
								) : null}
							</Pressable>
						))}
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
		paddingTop: spacing.sm,
		paddingBottom: spacing.xl,
		paddingHorizontal: spacing.md,
		gap: spacing.sm,
	},
	grabber: {
		alignSelf: "center",
		width: 38,
		height: 4,
		borderRadius: radii.pill,
		backgroundColor: colors.border,
	},
	header: {
		flexDirection: "row",
		alignItems: "center",
		gap: spacing.sm,
		minHeight: 36,
	},
	title: {
		color: colors.text,
		fontSize: fontSizes.md,
		fontWeight: "700",
		flex: 1,
	},
	closeButton: {
		width: 32,
		height: 32,
		borderRadius: radii.pill,
		alignItems: "center",
		justifyContent: "center",
		backgroundColor: colors.surfaceRaised,
	},
	options: { gap: 2 },
	option: {
		flexDirection: "row",
		alignItems: "center",
		gap: spacing.sm,
		minHeight: 52,
		paddingHorizontal: spacing.sm,
		borderRadius: radii.md,
	},
	optionPressed: { backgroundColor: colors.surfaceRaised },
	optionDisabled: { opacity: 0.5 },
	optionIcon: {
		width: 36,
		height: 36,
		borderRadius: radii.pill,
		backgroundColor: colors.surfaceRaised,
		alignItems: "center",
		justifyContent: "center",
	},
	optionIconDanger: { backgroundColor: colors.dangerSurface },
	optionLabel: {
		color: colors.text,
		fontSize: fontSizes.sm,
		fontWeight: "500",
		flex: 1,
	},
	optionLabelDanger: { color: colors.dangerSoft },
});
