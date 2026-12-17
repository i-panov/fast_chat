import { Image, StyleSheet, Text, View } from "react-native";
import { useMobileFileUri } from "../../app/hooks/useMobileAttachment.ts";

interface MobileAvatarProps {
	avatarUrl?: string;
	token?: string;
	label: string;
	size?: number;
}

export function MobileAvatar({
	avatarUrl,
	token,
	label,
	size = 44,
}: MobileAvatarProps) {
	const { uri } = useMobileFileUri(avatarUrl, token);
	if (uri !== null) {
		return (
			<Image
				source={{ uri }}
				style={{ width: size, height: size, borderRadius: size / 2 }}
			/>
		);
	}
	return (
		<View
			style={[
				styles.fallback,
				{ width: size, height: size, borderRadius: size / 2 },
			]}
		>
			<Text style={[styles.text, { fontSize: Math.max(12, size * 0.4) }]}>
				{label.slice(0, 1).toUpperCase() || "?"}
			</Text>
		</View>
	);
}

const styles = StyleSheet.create({
	fallback: {
		backgroundColor: "#2b3445",
		alignItems: "center",
		justifyContent: "center",
	},
	text: { color: "#dbe5ff", fontWeight: "700" },
});
