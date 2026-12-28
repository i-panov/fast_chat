import { Ionicons } from "@expo/vector-icons";
import { VideoTrack } from "@livekit/react-native";
import { type Participant, Track } from "livekit-client";
import { Pressable, StyleSheet, Text, View } from "react-native";

export function participantName(participant: Participant): string {
	if (participant.name !== undefined && participant.name !== "") {
		return participant.name;
	}
	const nick = participant.identity.split(":")[0];
	return nick !== undefined && nick !== "" ? nick : participant.identity;
}

type TileVariant = "full" | "pip" | "card";

export function GroupCallParticipantTile({
	participant,
	mirror,
	speaking,
	variant,
	fit = "cover",
	selected = false,
	testID,
	onPress,
}: {
	participant: Participant;
	mirror: boolean;
	speaking: boolean;
	variant: TileVariant;
	fit?: "cover" | "contain";
	selected?: boolean;
	testID: string;
	onPress?: () => void;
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
	const compact = variant === "card";

	return (
		<Pressable
			testID={testID}
			disabled={onPress === undefined}
			onPress={onPress}
			style={[
				styles.tile,
				variant === "full" ? styles.fullTile : null,
				variant === "pip" ? styles.pipTile : null,
				variant === "card" ? styles.cardTile : null,
				selected ? styles.selectedTile : null,
				speaking ? styles.speakingTile : null,
			]}
		>
			{showVideo && publication !== undefined ? (
				<VideoTrack
					trackRef={{ participant, publication, source }}
					style={styles.video}
					objectFit={isScreen || fit === "contain" ? "contain" : "cover"}
					mirror={!isScreen && mirror}
				/>
			) : (
				<View style={styles.placeholder}>
					<View style={compact ? styles.cardAvatar : styles.avatar}>
						<Text style={compact ? styles.cardAvatarText : styles.avatarText}>
							{name.charAt(0).toUpperCase()}
						</Text>
					</View>
					<Ionicons
						name={participant.isMicrophoneEnabled === false ? "mic-off" : "mic"}
						size={compact ? 12 : 14}
						color="#9aa5b8"
					/>
				</View>
			)}
			<Text style={compact ? styles.cardName : styles.name} numberOfLines={1}>
				{name}
			</Text>
		</Pressable>
	);
}

const styles = StyleSheet.create({
	tile: {
		borderRadius: 12,
		overflow: "hidden",
		backgroundColor: "#15171c",
	},
	fullTile: {
		flex: 1,
		width: "100%",
		height: "100%",
		borderRadius: 0,
	},
	pipTile: {
		position: "absolute",
		right: 12,
		bottom: 12,
		width: 112,
		height: 152,
		borderWidth: 2,
		borderColor: "#373a40",
		borderRadius: 12,
	},
	cardTile: {
		width: 116,
		height: 74,
		borderWidth: 2,
		borderColor: "transparent",
		borderRadius: 10,
	},
	selectedTile: { borderColor: "#7aa2ff" },
	speakingTile: { borderWidth: 2, borderColor: "#51cf66" },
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
	cardAvatar: {
		width: 30,
		height: 30,
		borderRadius: 15,
		backgroundColor: "#2b4f8b",
		alignItems: "center",
		justifyContent: "center",
	},
	cardAvatarText: { color: "#f4f6fb", fontSize: 13, fontWeight: "700" },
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
	cardName: {
		position: "absolute",
		left: 5,
		bottom: 4,
		color: "#f4f6fb",
		fontSize: 10,
		backgroundColor: "rgba(0,0,0,0.55)",
		paddingHorizontal: 4,
		paddingVertical: 1,
		borderRadius: 4,
		overflow: "hidden",
	},
});
