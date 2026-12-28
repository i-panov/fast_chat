import { Ionicons } from "@expo/vector-icons";
import { RTCView } from "@livekit/react-native-webrtc";
import { useEffect } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import type { MobileCall } from "../../app/hooks/call/useMobileCall.ts";
import { useI18n } from "../../i18n/store.ts";

const MINIMIZE_LABEL_KEY = "call.minimize";
const TRANSPORT_ENCRYPTED_KEY = "call.transportEncrypted";

interface CallScreenProps {
	call: MobileCall;
	peerName: string;
	onMinimize?: () => void;
	onSnoozeIncoming?: () => void;
}

function hasLiveVideo(
	stream:
		| { getVideoTracks(): Array<{ enabled: boolean; readyState: string }> }
		| undefined,
): boolean {
	return (
		stream
			?.getVideoTracks()
			.some((track) => track.enabled && track.readyState === "live") ?? false
	);
}

function IncomingCallView({
	call,
	name,
	onSnooze,
}: {
	call: MobileCall;
	name: string;
	onSnooze?: () => void;
}) {
	const { t } = useI18n();
	return (
		<View testID="call-incoming" style={styles.root}>
			{onSnooze !== undefined ? (
				<Pressable
					testID="call-snooze"
					style={styles.minimizeButton}
					accessibilityLabel={t(MINIMIZE_LABEL_KEY)}
					onPress={onSnooze}
				>
					<Text style={styles.minimizeText}>{t(MINIMIZE_LABEL_KEY)}</Text>
				</Pressable>
			) : null}
			<View style={styles.center}>
				<View style={styles.avatar}>
					<Text style={styles.avatarText}>{name.charAt(0).toUpperCase()}</Text>
				</View>
				<Text style={styles.title}>
					{t("call.incomingFrom", { nick: name })}
				</Text>
				<Text style={styles.subtitle}>{t(TRANSPORT_ENCRYPTED_KEY)}</Text>
			</View>
			<View style={styles.incomingActions}>
				<Pressable
					testID="call-reject"
					style={[styles.roundButton, styles.rejectButton]}
					accessibilityLabel={t("call.reject")}
					onPress={() => {
						void call.reject();
					}}
				>
					<Ionicons
						name="call"
						size={26}
						color="#fff"
						style={styles.hangupIcon}
					/>
				</Pressable>
				<Pressable
					testID="call-accept"
					style={[styles.roundButton, styles.acceptButton]}
					accessibilityLabel={t("call.accept")}
					onPress={() => {
						void call.accept();
					}}
				>
					<Ionicons name="call" size={26} color="#fff" />
				</Pressable>
			</View>
		</View>
	);
}

function OutgoingCallView({
	call,
	name,
	onMinimize,
}: {
	call: MobileCall;
	name: string;
	onMinimize?: () => void;
}) {
	const { t } = useI18n();
	return (
		<View testID="call-outgoing" style={styles.root}>
			<View style={styles.center}>
				<View style={styles.avatar}>
					<Text style={styles.avatarText}>{name.charAt(0).toUpperCase()}</Text>
				</View>
				<Text style={styles.title}>{t("call.with", { nick: name })}</Text>
				<Text style={styles.subtitle}>{t("call.inProgress")}</Text>
			</View>
			{onMinimize !== undefined ? (
				<Pressable
					testID="call-minimize"
					style={styles.minimizeButton}
					accessibilityLabel={t(MINIMIZE_LABEL_KEY)}
					onPress={onMinimize}
				>
					<Ionicons name="chevron-down" size={22} color="#f1f3f5" />
				</Pressable>
			) : null}
			<View style={styles.controls}>
				<Pressable
					testID="call-hangup"
					style={[styles.roundButton, styles.rejectButton]}
					accessibilityLabel={t("call.hangup")}
					onPress={() => {
						void call.hangup();
					}}
				>
					<Ionicons
						name="call"
						size={26}
						color="#fff"
						style={styles.hangupIcon}
					/>
				</Pressable>
			</View>
		</View>
	);
}

export function CallScreen({
	call,
	peerName,
	onMinimize,
	onSnoozeIncoming,
}: CallScreenProps) {
	const { t } = useI18n();
	const state = call.state;
	const name = state.peerNick ?? peerName;
	const remoteVideo = hasLiveVideo(state.remoteStream);
	const localVideo = hasLiveVideo(state.localStream);

	let endedMessage: string | undefined;
	if (state.phase === "ended" && state.reason !== undefined) {
		if (state.reason === "timeout") {
			endedMessage =
				state.role === "caller"
					? t("call.notAnswered")
					: t("call.missed", { nick: name });
		} else if (state.reason === "peer-left" && state.role === "callee") {
			endedMessage = t("call.peerLeft");
		} else if (state.reason === "rejected" && state.role === "caller") {
			endedMessage = t("call.rejected");
		}
	}

	useEffect(() => {
		if (state.phase === "ended" && endedMessage === undefined) {
			call.dismiss();
		}
	}, [call, state.phase, endedMessage]);

	if (state.phase === "ended") {
		return (
			<View testID="call-ended" style={styles.ended}>
				{endedMessage !== undefined ? (
					<Text style={styles.endedText}>{endedMessage}</Text>
				) : null}
				<Pressable
					testID="call-dismiss"
					style={styles.smallButton}
					onPress={call.dismiss}
				>
					<Text style={styles.buttonText}>{t("call.close")}</Text>
				</Pressable>
			</View>
		);
	}

	if (state.phase === "incoming") {
		return (
			<IncomingCallView call={call} name={name} onSnooze={onSnoozeIncoming} />
		);
	}

	if (state.phase === "outgoing") {
		return <OutgoingCallView call={call} name={name} onMinimize={onMinimize} />;
	}

	return (
		<View testID="call-active" style={styles.root}>
			<Text style={styles.encryptionBadge}>{t(TRANSPORT_ENCRYPTED_KEY)}</Text>
			{onMinimize !== undefined ? (
				<Pressable
					testID="call-minimize"
					style={styles.minimizeButton}
					accessibilityLabel={t(MINIMIZE_LABEL_KEY)}
					onPress={onMinimize}
				>
					<Ionicons name="chevron-down" size={22} color="#f1f3f5" />
				</Pressable>
			) : null}
			<View style={styles.stage}>
				{remoteVideo && state.remoteStream !== undefined ? (
					<RTCView
						streamURL={state.remoteStream.toURL()}
						style={styles.remoteVideo}
						objectFit="cover"
					/>
				) : (
					<View style={styles.center}>
						<View style={styles.avatar}>
							<Text style={styles.avatarText}>
								{name.charAt(0).toUpperCase()}
							</Text>
						</View>
						<Text style={styles.title}>{name}</Text>
						<Text style={styles.subtitle}>{t(TRANSPORT_ENCRYPTED_KEY)}</Text>
					</View>
				)}
				{localVideo && state.localStream !== undefined ? (
					<RTCView
						streamURL={state.localStream.toURL()}
						style={styles.localVideo}
						objectFit="cover"
						zOrder={1}
						mirror={state.facingMode !== "environment"}
					/>
				) : null}
			</View>
			<View style={styles.controls}>
				<Pressable
					testID="call-mute"
					style={[
						styles.controlButton,
						state.muted ? styles.controlActive : null,
					]}
					accessibilityLabel={state.muted ? t("call.unmute") : t("call.mute")}
					onPress={call.toggleMute}
				>
					<Ionicons
						name={state.muted ? "mic-off" : "mic"}
						size={22}
						color="#f1f3f5"
					/>
				</Pressable>
				{state.localStream?.getVideoTracks().length !== 0 ? (
					<Pressable
						testID="call-camera"
						style={[
							styles.controlButton,
							!state.cameraOn ? styles.controlActive : null,
						]}
						accessibilityLabel={
							state.cameraOn ? t("call.cameraOff") : t("call.cameraOn")
						}
						onPress={call.toggleCamera}
					>
						<Ionicons
							name={state.cameraOn ? "videocam" : "videocam-off"}
							size={22}
							color="#f1f3f5"
						/>
					</Pressable>
				) : null}
				{state.canSwitchCamera === true ? (
					<Pressable
						testID="call-switch-camera"
						style={styles.controlButton}
						accessibilityLabel={t("call.switchCamera")}
						onPress={call.switchCamera}
					>
						<Ionicons name="camera-reverse-outline" size={22} color="#f1f3f5" />
					</Pressable>
				) : null}
				<Pressable
					testID="call-hangup"
					style={[styles.controlButton, styles.hangupButton]}
					accessibilityLabel={t("call.hangup")}
					onPress={() => {
						void call.hangup();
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
	root: { flex: 1, backgroundColor: "#0b0d10", padding: 16 },
	encryptionBadge: {
		position: "absolute",
		top: 18,
		left: 16,
		color: "#8fd19e",
		fontSize: 11,
		fontWeight: "600",
		zIndex: 2,
	},
	minimizeButton: {
		position: "absolute",
		top: 14,
		right: 14,
		zIndex: 2,
		minWidth: 40,
		height: 40,
		borderRadius: 20,
		paddingHorizontal: 12,
		backgroundColor: "#25262b",
		alignItems: "center",
		justifyContent: "center",
	},
	minimizeText: { color: "#f1f3f5", fontSize: 12, fontWeight: "600" },
	stage: { flex: 1, borderRadius: 16, overflow: "hidden" },
	center: {
		flex: 1,
		alignItems: "center",
		justifyContent: "center",
		gap: 12,
	},
	remoteVideo: { flex: 1, backgroundColor: "#000" },
	localVideo: {
		position: "absolute",
		right: 12,
		top: 12,
		width: 110,
		height: 160,
		borderRadius: 10,
		backgroundColor: "#000",
	},
	avatar: {
		width: 96,
		height: 96,
		borderRadius: 48,
		backgroundColor: "#2b4f8b",
		alignItems: "center",
		justifyContent: "center",
	},
	avatarText: { color: "#f4f6fb", fontSize: 40, fontWeight: "700" },
	title: { color: "#f4f6fb", fontSize: 20, fontWeight: "600" },
	subtitle: { color: "#9aa5b8", fontSize: 13 },
	controls: {
		flexDirection: "row",
		justifyContent: "center",
		alignItems: "center",
		gap: 20,
		paddingVertical: 20,
	},
	incomingActions: {
		flexDirection: "row",
		justifyContent: "space-around",
		alignItems: "center",
		paddingVertical: 24,
	},
	roundButton: {
		width: 68,
		height: 68,
		borderRadius: 34,
		alignItems: "center",
		justifyContent: "center",
	},
	acceptButton: { backgroundColor: "#2f9e44" },
	rejectButton: { backgroundColor: "#e03131" },
	hangupIcon: { transform: [{ rotate: "135deg" }] },
	controlButton: {
		width: 56,
		height: 56,
		borderRadius: 28,
		backgroundColor: "#25262b",
		alignItems: "center",
		justifyContent: "center",
	},
	controlActive: { backgroundColor: "#e03131" },
	hangupButton: { backgroundColor: "#e03131" },
	smallButton: {
		backgroundColor: "#228be6",
		borderRadius: 10,
		paddingHorizontal: 20,
		paddingVertical: 10,
	},
	buttonText: { color: "#fff", fontSize: 15, fontWeight: "600" },
	ended: {
		flex: 1,
		backgroundColor: "#0b0d10",
		alignItems: "center",
		justifyContent: "center",
		gap: 16,
		padding: 24,
	},
	endedText: { color: "#f4f6fb", fontSize: 16, textAlign: "center" },
});
