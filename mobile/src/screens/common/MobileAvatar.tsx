import { Image, Pressable, StyleSheet, Text } from "react-native";
import { useMobileFileUri } from "../../app/hooks/media/useMobileAttachment.ts";

interface MobileAvatarProps {
	avatarUrl?: string;
	token?: string;
	label: string;
	size?: number;
	testID?: string;
	onPress?: () => void;
}

export function MobileAvatar({
	avatarUrl,
	token,
	label,
	size = 44,
	testID,
	onPress,
}: MobileAvatarProps) {
	const { uri, error, retry } = useMobileFileUri(avatarUrl, token);
	if (uri !== null) {
		const image = (
			<Image
				source={{ uri }}
				style={{ width: size, height: size, borderRadius: size / 2 }}
			/>
		);
		if (onPress === undefined) return image;
		return (
			<Pressable testID={testID} onPress={onPress}>
				{image}
			</Pressable>
		);
	}
	return (
		<Pressable
			testID={testID}
			style={[
				styles.fallback,
				{ width: size, height: size, borderRadius: size / 2 },
			]}
			onPress={() => {
				if (onPress !== undefined) {
					onPress();
					return;
				}
				if (error !== null) retry();
			}}
		>
			<Text style={[styles.text, { fontSize: Math.max(12, size * 0.4) }]}>
				{label.slice(0, 1).toUpperCase() || "?"}
			</Text>
			{error !== null ? <Text style={styles.error}>!</Text> : null}
		</Pressable>
	);
}

const styles = StyleSheet.create({
	fallback: {
		backgroundColor: "#2b3445",
		alignItems: "center",
		justifyContent: "center",
	},
	text: { color: "#dbe5ff", fontWeight: "700" },
	error: {
		position: "absolute",
		top: 1,
		right: 3,
		color: "#ff8a8a",
		fontSize: 12,
		fontWeight: "700",
	},
});
