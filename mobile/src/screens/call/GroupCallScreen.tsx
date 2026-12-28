import { Ionicons } from "@expo/vector-icons";
import { ScreenCapturePickerView } from "@livekit/react-native-webrtc";
import { useRef, useState } from "react";
import {
	findNodeHandle,
	Modal,
	NativeModules,
	Platform,
	Pressable,
	StyleSheet,
	Text,
	View,
} from "react-native";
import type { MobileGroupCall } from "../../app/hooks/call/useMobileGroupCall.ts";
import { useI18n } from "../../i18n/store.ts";
import {
	GroupCallParticipantTile as ParticipantTile,
	participantName,
} from "./GroupCallParticipantTile.tsx";

interface GroupCallScreenProps {
	groupCall: MobileGroupCall;
	title: string;
	onMinimize: () => void;
}

// eslint-disable-next-line max-lines-per-function -- screen composes multiple sections and callbacks.
export function GroupCallScreen({
	groupCall,
	title,
	onMinimize,
}: GroupCallScreenProps) {
	const { t } = useI18n();
	const screenCaptureRef = useRef<unknown>(null);
	const [participantsOpen, setParticipantsOpen] = useState(false);
	const [focusedId, setFocusedId] = useState<string | null>(null);
	const participants = groupCall.participants;
	const participantCount = Math.max(
		participants.length,
		groupCall.call?.participantCount ?? 0,
	);
	const activeSpeakerIds = new Set(groupCall.activeSpeakerIds);
	const videoParticipantIds = new Set(groupCall.videoParticipantIds);
	const focused =
		participants.find((participant) => participant.identity === focusedId) ??
		participants.find(
			(participant) =>
				!participant.isLocal && videoParticipantIds.has(participant.identity),
		) ??
		participants.find((participant) => !participant.isLocal) ??
		participants[0];
	const pipParticipant =
		participants.length === 2 && focused !== undefined
			? participants.find(
					(participant) => participant.identity !== focused.identity,
				)
			: undefined;
	const orderedParticipants = [...participants].sort((a, b) => {
		const preferredRank =
			(videoParticipantIds.has(a.identity) ? 0 : 1) -
			(videoParticipantIds.has(b.identity) ? 0 : 1);
		if (preferredRank !== 0) return preferredRank;
		const speakingRank =
			(activeSpeakerIds.has(a.identity) ? 0 : 1) -
			(activeSpeakerIds.has(b.identity) ? 0 : 1);
		if (speakingRank !== 0) return speakingRank;
		return Number(b.isLocal) - Number(a.isLocal);
	});

	const toggleScreenShare = () => {
		if (groupCall.screenShareEnabled) {
			void groupCall.setScreenShareEnabled(false);
			return;
		}
		if (Platform.OS !== "ios") {
			void groupCall.setScreenShareEnabled(true);
			return;
		}
		// iOS ReplayKit needs the system broadcast picker before the
		// LiveKit screen-share track can be created. The native Broadcast
		// Extension is packaged with the iOS target.
		void (async () => {
			try {
				const picker = NativeModules.LKRNScreenCapturePickerViewManager as
					| { show?: (tag: number) => Promise<void> | void }
					| undefined;
				const tag = findNodeHandle(screenCaptureRef.current as never);
				if (picker?.show !== undefined && tag !== null && tag !== undefined) {
					await picker.show(tag);
				}
				await groupCall.setScreenShareEnabled(true);
			} catch (err) {
				console.warn("screen share picker failed", err);
			}
		})();
	};

	return (
		<View testID="group-call-screen" style={styles.root}>
			{Platform.OS === "ios" ? (
				<View style={styles.screenPicker}>
					<ScreenCapturePickerView ref={screenCaptureRef as never} />
				</View>
			) : null}
			<View style={styles.header}>
				<View style={styles.headerInfo}>
					<Text style={styles.title} numberOfLines={1}>
						{title}
					</Text>
					<Text style={styles.subtitle}>
						{t("call.participants", { count: participantCount })} ·{" "}
						{groupCall.encrypted ? "E2EE" : t("call.notEncrypted")}
					</Text>
				</View>
				<Pressable
					testID="group-call-participants"
					style={styles.minimizeButton}
					accessibilityLabel={t("call.participantsList")}
					onPress={() => setParticipantsOpen(true)}
				>
					<Ionicons name="people-outline" size={22} color="#f1f3f5" />
				</Pressable>
				<Pressable
					testID="group-call-minimize"
					style={styles.minimizeButton}
					accessibilityLabel={t("call.minimize")}
					onPress={onMinimize}
				>
					<Ionicons name="chevron-down" size={22} color="#f1f3f5" />
				</Pressable>
			</View>
			{groupCall.mediaWarning !== null ? (
				<Text style={styles.warning}>
					{t(`call.mediaWarning.${groupCall.mediaWarning}`)}
				</Text>
			) : null}
			<View testID="group-call-stage" style={styles.stage}>
				{focused !== undefined ? (
					<ParticipantTile
						key={`full-${focused.identity}`}
						testID={`group-call-full-${focused.identity}`}
						participant={focused}
						variant="full"
						fit={participants.length > 2 ? "contain" : "cover"}
						mirror={focused.isLocal && groupCall.facingMode !== "environment"}
						speaking={activeSpeakerIds.has(focused.identity)}
					/>
				) : null}
				{pipParticipant !== undefined ? (
					<ParticipantTile
						key={`pip-${pipParticipant.identity}`}
						testID={`group-call-pip-${pipParticipant.identity}`}
						participant={pipParticipant}
						variant="pip"
						mirror={
							pipParticipant.isLocal && groupCall.facingMode !== "environment"
						}
						speaking={activeSpeakerIds.has(pipParticipant.identity)}
						onPress={() => setFocusedId(pipParticipant.identity)}
					/>
				) : null}
				{participants.length > 2 ? (
					<View style={styles.filmstrip}>
						{orderedParticipants.map((participant) => (
							<ParticipantTile
								key={`card-${participant.identity}`}
								testID={`group-call-card-${participant.identity}`}
								participant={participant}
								variant="card"
								selected={participant.identity === focused?.identity}
								mirror={
									participant.isLocal && groupCall.facingMode !== "environment"
								}
								speaking={activeSpeakerIds.has(participant.identity)}
								onPress={() => setFocusedId(participant.identity)}
							/>
						))}
					</View>
				) : null}
			</View>
			<Modal
				visible={participantsOpen}
				transparent
				animationType="fade"
				onRequestClose={() => setParticipantsOpen(false)}
			>
				<View style={styles.modalBackdrop}>
					<View style={styles.modalCard}>
						<Text style={styles.modalTitle}>{t("call.participantsList")}</Text>
						{participants.map((participant) => (
							<View key={participant.identity} style={styles.participantRow}>
								<Text style={styles.participantName}>
									{participantName(participant)}
								</Text>
								<Text style={styles.participantMeta}>
									{participant.isMicrophoneEnabled === false
										? t("call.micOff")
										: t("call.micOn")}
								</Text>
							</View>
						))}
						<Pressable
							style={styles.modalClose}
							onPress={() => setParticipantsOpen(false)}
						>
							<Text style={styles.modalCloseText}>{t("Close")}</Text>
						</Pressable>
					</View>
				</View>
			</Modal>
			<View style={styles.controls}>
				<Pressable
					testID="group-call-mute"
					style={[
						styles.controlButton,
						!groupCall.micEnabled ? styles.controlActive : null,
					]}
					accessibilityLabel={
						groupCall.micEnabled ? t("call.mute") : t("call.unmute")
					}
					onPress={() => {
						void groupCall.setMicEnabled(!groupCall.micEnabled);
					}}
				>
					<Ionicons
						name={groupCall.micEnabled ? "mic" : "mic-off"}
						size={22}
						color="#f1f3f5"
					/>
				</Pressable>
				<Pressable
					testID="group-call-camera"
					style={[
						styles.controlButton,
						!groupCall.cameraEnabled ? styles.controlActive : null,
					]}
					accessibilityLabel={
						groupCall.cameraEnabled ? t("call.cameraOff") : t("call.cameraOn")
					}
					onPress={() => {
						void groupCall.setCameraEnabled(!groupCall.cameraEnabled);
					}}
				>
					<Ionicons
						name={groupCall.cameraEnabled ? "videocam" : "videocam-off"}
						size={22}
						color="#f1f3f5"
					/>
				</Pressable>
				<Pressable
					testID="group-call-screen-share"
					style={[
						styles.controlButton,
						groupCall.screenShareEnabled ? styles.controlShare : null,
					]}
					accessibilityLabel={
						groupCall.screenShareEnabled
							? t("call.screenShareOff")
							: t("call.screenShareOn")
					}
					accessibilityState={{ selected: groupCall.screenShareEnabled }}
					disabled={groupCall.audioOnly && !groupCall.screenShareEnabled}
					onPress={toggleScreenShare}
				>
					<Ionicons
						name={
							groupCall.screenShareEnabled
								? "stop-circle-outline"
								: "desktop-outline"
						}
						size={22}
						color="#f1f3f5"
					/>
				</Pressable>
				{groupCall.canSwitchCamera ? (
					<Pressable
						testID="group-call-switch-camera"
						style={styles.controlButton}
						accessibilityLabel={t("call.switchCamera")}
						onPress={() => {
							void groupCall.switchCamera();
						}}
					>
						<Ionicons name="camera-reverse-outline" size={22} color="#f1f3f5" />
					</Pressable>
				) : null}
				<Pressable
					testID="group-call-audio-only"
					style={[
						styles.controlButton,
						groupCall.audioOnly ? styles.controlSound : null,
					]}
					accessibilityLabel={t("call.audioOnly")}
					onPress={() => {
						void groupCall.toggleAudioOnly();
					}}
				>
					<Ionicons name="headset-outline" size={22} color="#f1f3f5" />
				</Pressable>
				<Pressable
					testID="group-call-leave"
					style={[styles.controlButton, styles.leaveButton]}
					accessibilityLabel={t("call.leave")}
					onPress={() => {
						void groupCall.leave();
					}}
				>
					<Ionicons
						name="call"
						size={22}
						color="#fff"
						style={styles.hangupIcon}
					/>
				</Pressable>
			</View>
		</View>
	);
}

const styles = StyleSheet.create({
	root: { flex: 1, backgroundColor: "#0b0d10" },
	header: {
		flexDirection: "row",
		alignItems: "center",
		justifyContent: "space-between",
		paddingHorizontal: 14,
		paddingVertical: 10,
		backgroundColor: "#15171c",
	},
	headerInfo: { flex: 1, minWidth: 0, gap: 2 },
	title: { color: "#f4f6fb", fontSize: 16, fontWeight: "700" },
	subtitle: { color: "#9aa5b8", fontSize: 12 },
	minimizeButton: {
		width: 40,
		height: 40,
		borderRadius: 20,
		backgroundColor: "#25262b",
		alignItems: "center",
		justifyContent: "center",
	},
	warning: {
		color: "#f3b562",
		fontSize: 12,
		paddingHorizontal: 14,
		paddingVertical: 6,
	},
	stage: {
		flex: 1,
		overflow: "hidden",
		backgroundColor: "#000",
	},
	filmstrip: {
		position: "absolute",
		left: 0,
		right: 0,
		bottom: 8,
		flexDirection: "row",
		gap: 8,
		paddingHorizontal: 12,
	},
	modalBackdrop: {
		flex: 1,
		backgroundColor: "rgba(0,0,0,0.65)",
		justifyContent: "center",
		padding: 24,
	},
	modalCard: {
		backgroundColor: "#15171c",
		borderRadius: 14,
		padding: 16,
		gap: 10,
	},
	modalTitle: { color: "#f4f6fb", fontSize: 17, fontWeight: "700" },
	participantRow: {
		flexDirection: "row",
		justifyContent: "space-between",
		gap: 12,
	},
	participantName: { color: "#f4f6fb", fontSize: 14 },
	participantMeta: { color: "#9aa5b8", fontSize: 12 },
	modalClose: { alignItems: "center", paddingVertical: 8 },
	modalCloseText: { color: "#f4f6fb", fontSize: 14 },
	screenPicker: {
		position: "absolute",
		width: 1,
		height: 1,
		opacity: 0,
		top: 0,
		left: 0,
	},
	controls: {
		flexDirection: "row",
		justifyContent: "center",
		alignItems: "center",
		gap: 14,
		paddingVertical: 18,
		backgroundColor: "#15171c",
	},
	controlButton: {
		width: 54,
		height: 54,
		borderRadius: 27,
		backgroundColor: "#25262b",
		alignItems: "center",
		justifyContent: "center",
	},
	controlActive: { backgroundColor: "#e03131" },
	controlSound: { backgroundColor: "#2f9e44" },
	controlShare: { backgroundColor: "#2f9e44" },
	leaveButton: { backgroundColor: "#e03131" },
	hangupIcon: { transform: [{ rotate: "135deg" }] },
});
