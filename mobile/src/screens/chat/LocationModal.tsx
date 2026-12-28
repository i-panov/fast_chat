import { getAccountScope } from "@fastchat/shared/e2ee/keys";
import * as Location from "expo-location";
import { useEffect, useState } from "react";
import {
	ActivityIndicator,
	Modal,
	Pressable,
	StyleSheet,
	Text,
	TextInput,
	View,
} from "react-native";
import { useI18n } from "../../i18n/store.ts";
import { OsmMap } from "./OsmMap.tsx";

interface LocationModalProps {
	visible: boolean;
	onClose: () => void;
	onPick: (location: { lat: number; lng: number }) => void;
}

const FALLBACK = { lat: 55.7558, lng: 37.6173 };

interface CachedLocation {
	scope: string;
	location: { lat: number; lng: number };
}

// Kept in memory only and bound to the active account, mirroring the web
// geolocationCache: coordinates are sensitive and must not survive logout or
// leak across an account switch.
let cachedLocation: CachedLocation | null = null;

function currentScope(): string {
	try {
		return getAccountScope();
	} catch {
		return "";
	}
}

function getCachedLocation(): { lat: number; lng: number } | null {
	const scope = currentScope();
	return cachedLocation !== null && cachedLocation.scope === scope
		? cachedLocation.location
		: null;
}

function cacheLocation(location: { lat: number; lng: number }): void {
	cachedLocation = { scope: currentScope(), location };
}

export function LocationModal({
	visible,
	onClose,
	onPick,
}: LocationModalProps) {
	const { t } = useI18n();
	const [center, setCenter] = useState(FALLBACK);
	const [lat, setLat] = useState(`${FALLBACK.lat}`);
	const [lng, setLng] = useState(`${FALLBACK.lng}`);
	const [error, setError] = useState<string | null>(null);
	const [locating, setLocating] = useState(false);

	useEffect(() => {
		if (!visible) return;
		let cancelled = false;
		const cached = getCachedLocation();
		if (cached !== null) {
			setCenter(cached);
			setLat(`${cached.lat}`);
			setLng(`${cached.lng}`);
		}
		void (async () => {
			try {
				const permission = await Location.requestForegroundPermissionsAsync();
				if (String(permission.status) !== "granted") return;
				const pos = await Location.getCurrentPositionAsync({
					accuracy: Location.Accuracy.High,
				});
				if (cancelled) return;
				const loc = { lat: pos.coords.latitude, lng: pos.coords.longitude };
				cacheLocation(loc);
				setCenter(loc);
				setLat(`${loc.lat}`);
				setLng(`${loc.lng}`);
			} catch {
				// Stay on the cached or fallback center; the user can tap the map.
			}
		})();
		return () => {
			cancelled = true;
		};
	}, [visible]);

	async function locate(): Promise<void> {
		if (locating) return;
		setLocating(true);
		setError(null);
		try {
			const permission = await Location.requestForegroundPermissionsAsync();
			if (String(permission.status) !== "granted") {
				setError(t("Location permission denied"));
				return;
			}
			const pos = await Location.getCurrentPositionAsync({
				accuracy: Location.Accuracy.High,
			});
			const loc = { lat: pos.coords.latitude, lng: pos.coords.longitude };
			cacheLocation(loc);
			setCenter(loc);
			setLat(`${loc.lat}`);
			setLng(`${loc.lng}`);
		} catch {
			setError(t("Could not get current location"));
		} finally {
			setLocating(false);
		}
	}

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
					<Text style={styles.hint}>{t("Tap the map to pick a location")}</Text>
					<OsmMap
						center={center}
						zoom={13}
						onPick={(loc) => {
							setCenter(loc);
							setLat(`${loc.lat}`);
							setLng(`${loc.lng}`);
						}}
					/>
					<View style={styles.row}>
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
					</View>
					{error !== null ? <Text style={styles.error}>{error}</Text> : null}
					<View style={styles.row}>
						<Pressable
							style={styles.secondaryButton}
							onPress={() => {
								void locate();
							}}
							disabled={locating}
						>
							{locating ? (
								<ActivityIndicator color="#cdd5e4" size="small" />
							) : (
								<Text style={styles.secondaryButtonText}>
									{t("Current location")}
								</Text>
							)}
						</Pressable>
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
	hint: { color: "#8f98ab", fontSize: 13 },
	input: {
		flex: 1,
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
		justifyContent: "center",
	},
	primaryButtonText: { color: "#fff", fontSize: 14, fontWeight: "600" },
	secondaryButton: {
		flex: 1,
		backgroundColor: "#1f2430",
		borderRadius: 10,
		paddingVertical: 11,
		alignItems: "center",
		justifyContent: "center",
	},
	secondaryButtonText: { color: "#cdd5e4", fontSize: 14, fontWeight: "600" },
	error: { color: "#ff8a8a", fontSize: 12 },
});
