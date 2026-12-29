import { Ionicons } from "@expo/vector-icons";
import { useState } from "react";
import { Modal, Pressable, StyleSheet, Text, View } from "react-native";
import { useI18n } from "../../../../i18n/store.ts";
import { ZoomablePhoto } from "./ZoomablePhoto.tsx";

export interface LightboxPhoto {
	id: string;
	uri: string;
}

interface ImageLightboxProps {
	photos: LightboxPhoto[];
	startId: string | null;
	onClose: () => void;
}

export function ImageLightbox({
	photos,
	startId,
	onClose,
}: ImageLightboxProps) {
	const { t } = useI18n();
	const initialIndex = Math.max(
		0,
		photos.findIndex((photo) => photo.id === startId),
	);
	const [current, setCurrent] = useState(initialIndex);
	if (startId === null || photos.length === 0) return null;
	const photo = photos[current];
	if (photo === undefined) return null;
	const navigate = (direction: -1 | 1) => {
		setCurrent((index) =>
			Math.max(0, Math.min(photos.length - 1, index + direction)),
		);
	};

	return (
		<Modal visible transparent animationType="fade" onRequestClose={onClose}>
			<View style={styles.root}>
				<ZoomablePhoto
					key={photo.id}
					id={photo.id}
					uri={photo.uri}
					canSwipePrev={current > 0}
					canSwipeNext={current < photos.length - 1}
					onNavigate={navigate}
				/>
				<Pressable
					testID="lightbox-close"
					style={styles.closeButton}
					accessibilityLabel={t("Close")}
					onPress={onClose}
				>
					<Ionicons name="close" size={22} color="#fff" />
				</Pressable>
				{photos.length > 1 ? (
					<View style={styles.counter}>
						<Text style={styles.counterText}>
							{current + 1} / {photos.length}
						</Text>
					</View>
				) : null}
			</View>
		</Modal>
	);
}

const styles = StyleSheet.create({
	root: {
		flex: 1,
		backgroundColor: "rgba(0,0,0,0.94)",
	},
	closeButton: {
		position: "absolute",
		top: 42,
		right: 16,
		width: 40,
		height: 40,
		borderRadius: 20,
		backgroundColor: "rgba(0,0,0,0.55)",
		alignItems: "center",
		justifyContent: "center",
	},
	counter: {
		position: "absolute",
		bottom: 36,
		alignSelf: "center",
		backgroundColor: "rgba(0,0,0,0.55)",
		borderRadius: 12,
		paddingHorizontal: 10,
		paddingVertical: 4,
	},
	counterText: { color: "#f4f6fb", fontSize: 12 },
});
