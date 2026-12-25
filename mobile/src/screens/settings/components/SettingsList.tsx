import { Ionicons } from "@expo/vector-icons";
import type { ComponentProps, ReactNode } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useI18n } from "../../../i18n/store.ts";
import { colors, fontSizes, radii, spacing } from "../../../platform/theme.ts";

export type SettingsIcon = ComponentProps<typeof Ionicons>["name"];

export function SettingsHeader({
	title,
	onBack,
}: {
	title: string;
	onBack: () => void;
}) {
	const { t } = useI18n();
	return (
		<View style={styles.header}>
			<Pressable
				testID="settings-back"
				style={({ pressed }) => [
					styles.headerButton,
					pressed && styles.pressed,
				]}
				hitSlop={6}
				accessibilityRole="button"
				accessibilityLabel={t("‹ Back")}
				onPress={onBack}
			>
				<Ionicons name="chevron-back" size={24} color={colors.accent} />
			</Pressable>
			<Text style={styles.headerTitle} numberOfLines={1}>
				{title}
			</Text>
		</View>
	);
}

export function SettingsSection({
	title,
	children,
}: {
	title?: string;
	children: ReactNode;
}) {
	return (
		<View style={styles.section}>
			{title !== undefined ? (
				<Text style={styles.sectionTitle}>{title}</Text>
			) : null}
			<View style={styles.group}>{children}</View>
		</View>
	);
}

interface SettingsRowProps {
	label: string;
	subtitle?: string;
	value?: string;
	icon?: SettingsIcon;
	iconColor?: string;
	onPress?: () => void;
	disabled?: boolean;
	destructive?: boolean;
	last?: boolean;
	showChevron?: boolean;
	trailing?: ReactNode;
	testID?: string;
	accessibilityLabel?: string;
}

export function SettingsRow({
	label,
	subtitle,
	value,
	icon,
	iconColor,
	onPress,
	disabled = false,
	destructive = false,
	last = false,
	showChevron = true,
	trailing,
	testID,
	accessibilityLabel,
}: SettingsRowProps) {
	const content = (
		<>
			{icon !== undefined ? (
				<View
					style={[styles.iconWrap, destructive ? styles.iconWrapDanger : null]}
				>
					<Ionicons
						name={icon}
						size={19}
						color={
							destructive ? colors.dangerSoft : (iconColor ?? colors.accent)
						}
					/>
				</View>
			) : null}
			<View style={styles.rowBody}>
				<Text
					style={[styles.rowLabel, destructive ? styles.dangerText : null]}
					numberOfLines={1}
				>
					{label}
				</Text>
				{subtitle !== undefined ? (
					<Text style={styles.rowSubtitle} numberOfLines={1}>
						{subtitle}
					</Text>
				) : null}
			</View>
			{value !== undefined ? (
				<Text style={styles.rowValue} numberOfLines={1}>
					{value}
				</Text>
			) : null}
			{trailing}
			{onPress !== undefined && showChevron && !destructive ? (
				<Ionicons name="chevron-forward" size={17} color={colors.mutedSoft} />
			) : null}
		</>
	);
	const rowStyle = [
		styles.row,
		last ? null : styles.rowDivider,
		disabled ? styles.disabled : null,
	];
	if (onPress === undefined) {
		return <View style={rowStyle}>{content}</View>;
	}
	return (
		<Pressable
			testID={testID}
			style={({ pressed }) => [
				...rowStyle,
				pressed && !disabled ? styles.rowPressed : null,
			]}
			disabled={disabled}
			accessibilityRole="button"
			accessibilityLabel={accessibilityLabel ?? label}
			accessibilityState={{ disabled }}
			onPress={onPress}
		>
			{content}
		</Pressable>
	);
}

const styles = StyleSheet.create({
	header: {
		flexDirection: "row",
		alignItems: "center",
		gap: spacing.xs,
		paddingHorizontal: spacing.sm,
		paddingVertical: spacing.sm,
		borderBottomWidth: 1,
		borderBottomColor: colors.borderSoft,
	},
	headerButton: {
		width: 44,
		height: 44,
		borderRadius: radii.pill,
		alignItems: "center",
		justifyContent: "center",
	},
	headerTitle: {
		color: colors.text,
		fontSize: fontSizes.lg,
		fontWeight: "700",
		flex: 1,
	},
	pressed: { opacity: 0.7 },
	section: {
		marginTop: spacing.lg,
		marginHorizontal: spacing.lg,
	},
	sectionTitle: {
		color: colors.muted,
		fontSize: fontSizes.xs,
		fontWeight: "700",
		textTransform: "uppercase",
		letterSpacing: 0.8,
		marginBottom: spacing.sm,
		marginLeft: spacing.xs,
	},
	group: {
		backgroundColor: colors.surface,
		borderRadius: radii.lg,
		borderWidth: 1,
		borderColor: colors.borderSoft,
		overflow: "hidden",
	},
	row: {
		flexDirection: "row",
		alignItems: "center",
		gap: spacing.md,
		minHeight: 54,
		paddingHorizontal: spacing.md,
		paddingVertical: spacing.sm,
	},
	rowDivider: {
		borderBottomWidth: 1,
		borderBottomColor: colors.borderSoft,
	},
	rowPressed: { backgroundColor: colors.surfaceRaised },
	rowBody: { flex: 1, minWidth: 0, gap: 2 },
	rowLabel: {
		color: colors.text,
		fontSize: fontSizes.md,
		fontWeight: "500",
	},
	dangerText: { color: colors.dangerSoft },
	rowSubtitle: {
		color: colors.muted,
		fontSize: fontSizes.sm,
	},
	rowValue: {
		color: colors.muted,
		fontSize: fontSizes.sm,
		maxWidth: 140,
		textAlign: "right",
	},
	iconWrap: {
		width: 36,
		height: 36,
		borderRadius: radii.sm,
		backgroundColor: colors.surfaceRaised,
		alignItems: "center",
		justifyContent: "center",
	},
	iconWrapDanger: { backgroundColor: colors.dangerSurface },
	disabled: { opacity: 0.5 },
});
