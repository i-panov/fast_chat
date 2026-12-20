import { Ionicons } from "@expo/vector-icons";
import { Image } from "expo-image";
import { useVideoPlayer, VideoView } from "expo-video";
import type { StyleProp, ViewStyle } from "react-native";
import { StyleSheet, View } from "react-native";
import { useMobileVideoThumbnail } from "../../../app/hooks/media/useMobileVideoThumbnail.ts";

interface VideoAttachmentProps {
	uri: string;
	style?: StyleProp<ViewStyle>;
}

export function VideoAttachment({ uri, style }: VideoAttachmentProps) {
	const player = useVideoPlayer(uri, (instance) => {
		instance.loop = false;
	});

	return (
		<VideoView
			player={player}
			style={[styles.video, style]}
			contentFit="contain"
			nativeControls
		/>
	);
}

export function VideoPreview({ uri }: { uri: string }) {
	const thumbnail = useMobileVideoThumbnail(uri);
	return (
		<View style={styles.preview}>
			{thumbnail !== null ? (
				<Image
					source={thumbnail}
					style={styles.previewImage}
					contentFit="cover"
				/>
			) : (
				<View style={styles.previewPlaceholder}>
					<Ionicons name="videocam-outline" size={28} color="#9aa5b8" />
				</View>
			)}
			<View style={styles.playOverlay}>
				<Ionicons name="play" size={22} color="#fff" />
			</View>
		</View>
	);
}

const styles = StyleSheet.create({
	video: {
		width: 240,
		height: 170,
		borderRadius: 10,
		backgroundColor: "#000",
		marginTop: 4,
	},
	preview: {
		width: 240,
		height: 170,
		borderRadius: 10,
		overflow: "hidden",
		backgroundColor: "#11141a",
		marginTop: 4,
		alignItems: "center",
		justifyContent: "center",
	},
	previewImage: { width: "100%", height: "100%" },
	previewPlaceholder: {
		width: "100%",
		height: "100%",
		alignItems: "center",
		justifyContent: "center",
		backgroundColor: "#11141a",
	},
	playOverlay: {
		position: "absolute",
		width: 44,
		height: 44,
		borderRadius: 22,
		backgroundColor: "rgba(0,0,0,0.55)",
		alignItems: "center",
		justifyContent: "center",
	},
});
