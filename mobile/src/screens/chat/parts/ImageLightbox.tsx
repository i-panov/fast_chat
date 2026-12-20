import { Ionicons } from "@expo/vector-icons";
import { useState } from "react";
import {
	Dimensions,
	FlatList,
	Image,
	Modal,
	Pressable,
	StyleSheet,
	Text,
	View,
} from "react-native";
import { useI18n } from "../../../i18n/store.ts";

export interface LightboxPhoto {
	id: string;
	uri: string;
}

interface ImageLightboxProps {
	photos: LightboxPhoto[];
	startId: string | null;
	onClose: () => void;
}

const SCREEN_WIDTH = Dimensions.get("window").width;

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

	return (
		<Modal visible transparent animationType="fade" onRequestClose={onClose}>
			<View style={styles.root}>
				<FlatList
					data={photos}
					keyExtractor={(photo) => photo.id}
					horizontal
					pagingEnabled
					showsHorizontalScrollIndicator={false}
					initialScrollIndex={initialIndex}
					getItemLayout={(_, index) => ({
						length: SCREEN_WIDTH,
						offset: SCREEN_WIDTH * index,
						index,
					})}
					onMomentumScrollEnd={(event) => {
						const index = Math.round(
							event.nativeEvent.contentOffset.x / SCREEN_WIDTH,
						);
						setCurrent(Math.max(0, Math.min(photos.length - 1, index)));
					}}
					renderItem={({ item }) => (
						<View style={styles.page}>
							<Image
								source={{ uri: item.uri }}
								style={styles.image}
								resizeMode="contain"
								resizeMethod="resize"
							/>
						</View>
					)}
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
	page: {
		width: SCREEN_WIDTH,
		flex: 1,
		justifyContent: "center",
		alignItems: "center",
		padding: 12,
	},
	image: { width: SCREEN_WIDTH - 24, height: "80%" },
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
