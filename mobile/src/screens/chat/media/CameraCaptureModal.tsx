import {
	CameraView,
	useCameraPermissions,
	useMicrophonePermissions,
} from "expo-camera";
import { useRef, useState } from "react";
import {
	ActivityIndicator,
	Modal,
	Pressable,
	StyleSheet,
	Text,
	View,
} from "react-native";
import { useI18n } from "../../../i18n/store.ts";

export interface CapturedMedia {
	uri: string;
	name: string;
	mimeType: string;
}

interface CameraCaptureModalProps {
	visible: boolean;
	onClose: () => void;
	onCapture: (media: CapturedMedia) => void | Promise<void>;
}

export function CameraCaptureModal({
	visible,
	onClose,
	onCapture,
}: CameraCaptureModalProps) {
	const { t } = useI18n();
	const cameraRef = useRef<CameraView>(null);
	const [cameraPermission, requestCameraPermission] = useCameraPermissions();
	const [microphonePermission, requestMicrophonePermission] =
		useMicrophonePermissions();
	const [facing, setFacing] = useState<"back" | "front">("back");
	const [mode, setMode] = useState<"picture" | "video">("picture");
	const [recording, setRecording] = useState(false);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);

	const granted = cameraPermission?.granted === true;

	async function shoot(): Promise<void> {
		if (busy) return;
		setError(null);
		if (mode === "picture") {
			if (cameraRef.current === null) return;
			setBusy(true);
			try {
				const photo = await cameraRef.current.takePictureAsync();
				if (photo?.uri === undefined) throw new Error("no photo uri");
				await onCapture({
					uri: photo.uri,
					name: `photo-${Date.now()}.jpg`,
					mimeType: "image/jpeg",
				});
				onClose();
			} catch (err) {
				console.warn("camera capture failed", err);
				setError(t("Could not capture"));
			} finally {
				setBusy(false);
			}
			return;
		}
		if (recording) {
			cameraRef.current?.stopRecording();
			return;
		}
		if (cameraRef.current === null) return;
		if (microphonePermission?.granted !== true) {
			const permission = await requestMicrophonePermission();
			if (!permission.granted) {
				setError(
					t(
						"Microphone access is blocked. Allow it in the settings and try again.",
					),
				);
				return;
			}
		}
		setRecording(true);
		try {
			const video = await cameraRef.current.recordAsync();
			if (video?.uri === undefined) throw new Error("no video uri");
			await onCapture({
				uri: video.uri,
				name: `video-${Date.now()}.mp4`,
				mimeType: "video/mp4",
			});
			onClose();
		} catch (err) {
			console.warn("camera video capture failed", err);
			setError(t("Could not capture"));
		} finally {
			setRecording(false);
		}
	}

	return (
		<Modal
			visible={visible}
			animationType="slide"
			onRequestClose={() => {
				if (!recording) onClose();
			}}
		>
			<View style={styles.root}>
				<View style={styles.header}>
					<Pressable
						testID="camera-close"
						style={styles.headerButton}
						disabled={recording}
						onPress={onClose}
					>
						<Text style={styles.headerText}>{t("Close")}</Text>
					</Pressable>
					<Text style={styles.title}>{t("Camera")}</Text>
					<View style={styles.headerButton} />
				</View>
				{cameraPermission === null ? (
					<View style={styles.center}>
						<ActivityIndicator color="#7aa2ff" />
					</View>
				) : !granted ? (
					<View style={styles.center}>
						<Text style={styles.permissionText}>
							{t("Allow the camera to take photos and videos.")}
						</Text>
						<Pressable
							testID="camera-allow"
							style={styles.permissionButton}
							onPress={() => {
								void requestCameraPermission();
							}}
						>
							<Text style={styles.shutterText}>{t("Allow camera")}</Text>
						</Pressable>
					</View>
				) : (
					<>
						<CameraView
							ref={cameraRef}
							style={styles.preview}
							facing={facing}
							mode={mode}
						/>
						{error !== null ? <Text style={styles.error}>{error}</Text> : null}
						<View style={styles.controls}>
							<Pressable
								testID="camera-flip"
								style={styles.sideButton}
								disabled={recording || busy}
								onPress={() =>
									setFacing((current) =>
										current === "back" ? "front" : "back",
									)
								}
							>
								<Text style={styles.controlText}>{t("Switch camera")}</Text>
							</Pressable>
							{mode === "picture" ? (
								<Pressable
									testID="camera-shutter"
									style={styles.shutter}
									disabled={busy}
									onPress={() => {
										void shoot();
									}}
								>
									{busy ? (
										<ActivityIndicator color="#fff" />
									) : (
										<View style={styles.shutterInner} />
									)}
								</Pressable>
							) : (
								<Pressable
									testID="camera-shutter"
									style={[
										styles.shutter,
										recording ? styles.shutterRecording : null,
									]}
									onPress={() => {
										void shoot();
									}}
								>
									<View
										style={recording ? styles.stopInner : styles.shutterInner}
									/>
								</Pressable>
							)}
							<Pressable
								testID="camera-mode"
								style={styles.sideButton}
								disabled={recording || busy}
								onPress={() =>
									setMode((current) =>
										current === "picture" ? "video" : "picture",
									)
								}
							>
								<Text style={styles.controlText}>
									{mode === "picture" ? t("Video") : t("Photo")}
								</Text>
							</Pressable>
						</View>
					</>
				)}
			</View>
		</Modal>
	);
}

const styles = StyleSheet.create({
	root: { flex: 1, backgroundColor: "#000" },
	header: {
		flexDirection: "row",
		alignItems: "center",
		justifyContent: "space-between",
		paddingHorizontal: 12,
		paddingVertical: 10,
		backgroundColor: "#1a1b1e",
	},
	headerButton: { minWidth: 64, paddingVertical: 4 },
	headerText: { color: "#9fc0ff", fontSize: 15 },
	title: { color: "#f1f3f5", fontSize: 16, fontWeight: "600" },
	center: {
		flex: 1,
		alignItems: "center",
		justifyContent: "center",
		padding: 24,
		gap: 16,
	},
	permissionText: { color: "#ced4da", fontSize: 14, textAlign: "center" },
	permissionButton: {
		backgroundColor: "#228be6",
		borderRadius: 10,
		paddingHorizontal: 18,
		paddingVertical: 10,
	},
	preview: { flex: 1 },
	error: { color: "#ff8a8a", fontSize: 12, padding: 8, textAlign: "center" },
	controls: {
		flexDirection: "row",
		alignItems: "center",
		justifyContent: "space-between",
		paddingHorizontal: 18,
		paddingVertical: 18,
		backgroundColor: "#1a1b1e",
	},
	sideButton: { minWidth: 96, paddingVertical: 8, alignItems: "center" },
	controlText: { color: "#ced4da", fontSize: 13 },
	shutter: {
		width: 66,
		height: 66,
		borderRadius: 33,
		borderWidth: 4,
		borderColor: "#f1f3f5",
		alignItems: "center",
		justifyContent: "center",
	},
	shutterRecording: { borderColor: "#fa5252" },
	shutterInner: {
		width: 48,
		height: 48,
		borderRadius: 24,
		backgroundColor: "#f1f3f5",
	},
	stopInner: {
		width: 26,
		height: 26,
		borderRadius: 4,
		backgroundColor: "#fa5252",
	},
	shutterText: { color: "#fff", fontSize: 15, fontWeight: "600" },
});
