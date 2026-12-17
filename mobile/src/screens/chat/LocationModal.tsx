import { useState } from "react";
import {
	Modal,
	Pressable,
	StyleSheet,
	Text,
	TextInput,
	View,
} from "react-native";
import { useI18n } from "../../i18n/store.ts";

interface LocationModalProps {
	visible: boolean;
	onClose: () => void;
	onPick: (location: { lat: number; lng: number }) => void;
}

export function LocationModal({
	visible,
	onClose,
	onPick,
}: LocationModalProps) {
	const { t } = useI18n();
	const [lat, setLat] = useState("");
	const [lng, setLng] = useState("");
	const [error, setError] = useState<string | null>(null);

	function submit(): void {
		const latValue = Number(lat.trim());
		const lngValue = Number(lng.trim());
		if (
			lat.trim() === "" ||
			lng.trim() === "" ||
			Number.isNaN(latValue) ||
			Number.isNaN(lngValue) ||
			latValue < -90 ||
			latValue > 90 ||
			lngValue < -180 ||
			lngValue > 180
		) {
			setError(t("Enter valid latitude (-90..90) and longitude (-180..180)"));
			return;
		}
		setError(null);
		onPick({ lat: latValue, lng: lngValue });
		setLat("");
		setLng("");
		onClose();
	}

	return (
		<Modal
			visible={visible}
			transparent
			animationType="fade"
			onRequestClose={onClose}
		>
			<View style={styles.backdrop}>
				<View style={styles.card}>
					<Text style={styles.title}>{t("Send location")}</Text>
					<TextInput
						style={styles.input}
						placeholder={t("Latitude")}
						placeholderTextColor="#6b7280"
						keyboardType="decimal-pad"
						value={lat}
						onChangeText={setLat}
					/>
					<TextInput
						style={styles.input}
						placeholder={t("Longitude")}
						placeholderTextColor="#6b7280"
						keyboardType="decimal-pad"
						value={lng}
						onChangeText={setLng}
					/>
					{error !== null ? <Text style={styles.error}>{error}</Text> : null}
					<View style={styles.row}>
						<Pressable style={styles.secondaryButton} onPress={onClose}>
							<Text style={styles.secondaryButtonText}>{t("Cancel")}</Text>
						</Pressable>
						<Pressable style={styles.primaryButton} onPress={submit}>
							<Text style={styles.primaryButtonText}>{t("Attach")}</Text>
						</Pressable>
					</View>
				</View>
			</View>
		</Modal>
	);
}

const styles = StyleSheet.create({
	backdrop: {
		flex: 1,
		backgroundColor: "rgba(0,0,0,0.6)",
		justifyContent: "center",
		padding: 20,
	},
	card: {
		backgroundColor: "#1a1d24",
		borderRadius: 16,
		padding: 18,
		gap: 10,
	},
	title: { color: "#f4f6fb", fontSize: 18, fontWeight: "700" },
	input: {
		backgroundColor: "#11141a",
		color: "#f4f6fb",
		borderRadius: 10,
		paddingHorizontal: 14,
		paddingVertical: 11,
		fontSize: 15,
	},
	row: { flexDirection: "row", gap: 8 },
	primaryButton: {
		flex: 1,
		backgroundColor: "#3b82f6",
		borderRadius: 10,
		paddingVertical: 11,
		alignItems: "center",
	},
	primaryButtonText: { color: "#fff", fontSize: 14, fontWeight: "600" },
	secondaryButton: {
		flex: 1,
		backgroundColor: "#1f2430",
		borderRadius: 10,
		paddingVertical: 11,
		alignItems: "center",
	},
	secondaryButtonText: { color: "#cdd5e4", fontSize: 14, fontWeight: "600" },
	error: { color: "#ff8a8a", fontSize: 12 },
});
