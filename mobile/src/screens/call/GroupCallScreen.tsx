import { Ionicons } from "@expo/vector-icons";
import { VideoTrack } from "@livekit/react-native";
import { ScreenCapturePickerView } from "@livekit/react-native-webrtc";
import { type Participant, Track } from "livekit-client";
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

interface GroupCallScreenProps {
	groupCall: MobileGroupCall;
	title: string;
	onMinimize: () => void;
}

function participantName(participant: Participant): string {
	if (participant.name !== undefined && participant.name !== "") {
		return participant.name;
	}
	const nick = participant.identity.split(":")[0];
	return nick !== undefined && nick !== "" ? nick : participant.identity;
}

function ParticipantTile({
	participant,
	mirror,
	speaking,
}: {
	participant: Participant;
	mirror: boolean;
	speaking: boolean;
}) {
	const screenPublication = participant.getTrackPublication(
		Track.Source.ScreenShare,
	);
	const isScreen = screenPublication?.track !== undefined;
	const publication = isScreen
		? screenPublication
		: participant.getTrackPublication(Track.Source.Camera);
	const source = isScreen ? Track.Source.ScreenShare : Track.Source.Camera;
	const track = publication?.track;
	const subscribed =
		(publication as { isSubscribed?: boolean } | undefined)?.isSubscribed !==
		false;
	const showVideo =
		track !== undefined &&
		subscribed &&
		(isScreen || participant.isCameraEnabled !== false);
	const name = participantName(participant);

	return (
		<View
			style={[
				styles.tile,
				isScreen ? styles.screenTile : null,
				speaking ? styles.speakingTile : null,
			]}
		>
			{showVideo && publication !== undefined ? (
				<VideoTrack
					trackRef={{ participant, publication, source }}
					style={styles.video}
					objectFit={isScreen ? "contain" : "cover"}
					mirror={!isScreen && mirror}
				/>
			) : (
				<View style={styles.placeholder}>
					<View style={styles.avatar}>
						<Text style={styles.avatarText}>
							{name.charAt(0).toUpperCase()}
						</Text>
					</View>
					<Ionicons
						name={participant.isMicrophoneEnabled === false ? "mic-off" : "mic"}
						size={14}
						color="#9aa5b8"
					/>
				</View>
			)}
			<Text style={styles.name} numberOfLines={1}>
				{name}
			</Text>
		</View>
	);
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
	const participants = groupCall.participants;
	const participantCount = Math.max(
		participants.length,
		groupCall.call?.participantCount ?? 0,
	);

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
			<View style={styles.grid}>
				{participants.map((participant) => (
					<ParticipantTile
						key={participant.identity}
						participant={participant}
						mirror={
							participant.isLocal && groupCall.facingMode !== "environment"
						}
						speaking={groupCall.activeSpeakerIds.includes(participant.identity)}
					/>
				))}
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
							<Text style={styles.name}>{t("Close")}</Text>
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
	grid: {
		flex: 1,
		flexDirection: "row",
		flexWrap: "wrap",
		alignContent: "center",
		gap: 6,
		padding: 6,
	},
	tile: {
		width: "49%",
		flexGrow: 1,
		height: 220,
		borderRadius: 12,
		overflow: "hidden",
		backgroundColor: "#15171c",
	},
	screenTile: {
		width: "100%",
		flexGrow: 0,
	},
	speakingTile: { borderWidth: 2, borderColor: "#51cf66" },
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
	screenPicker: {
		position: "absolute",
		width: 1,
		height: 1,
		opacity: 0,
		top: 0,
		left: 0,
	},
	video: { flex: 1, backgroundColor: "#000" },
	placeholder: {
		flex: 1,
		alignItems: "center",
		justifyContent: "center",
		gap: 8,
	},
	avatar: {
		width: 64,
		height: 64,
		borderRadius: 32,
		backgroundColor: "#2b4f8b",
		alignItems: "center",
		justifyContent: "center",
	},
	avatarText: { color: "#f4f6fb", fontSize: 26, fontWeight: "700" },
	name: {
		position: "absolute",
		left: 8,
		bottom: 8,
		color: "#f4f6fb",
		fontSize: 12,
		backgroundColor: "rgba(0,0,0,0.55)",
		paddingHorizontal: 6,
		paddingVertical: 2,
		borderRadius: 6,
		overflow: "hidden",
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
