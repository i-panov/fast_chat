import {
	ActionIcon,
	Alert,
	Avatar,
	Badge,
	Box,
	Button,
	Group,
	Modal,
	SimpleGrid,
	Stack,
	Text,
	ThemeIcon,
} from "@mantine/core";
import { type Participant, Track } from "livekit-client";
import {
	Headphones,
	Mic,
	MicOff,
	Minimize2,
	PhoneOff,
	Users,
	Video,
	VideoOff,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { MediaWarning } from "../../calls/groupCallManager.ts";

interface Props {
	open: boolean;
	participants: Participant[];
	encrypted: boolean;
	micEnabled: boolean;
	cameraEnabled: boolean;
	mediaWarning: MediaWarning;
	audioOnly: boolean;
	activeSpeakerIds: string[];
	videoParticipantIds: string[];
	onToggleMic: () => void;
	onToggleCamera: () => void;
	onToggleAudioOnly: () => void;
	onLeave: () => void;
	onMinimize: () => void;
}

// ParticipantTile renders one camera feed, or the avatar when the camera is
// off. The audio element is separate: a video element muted by autoplay rules
// must not silence the call.
function ParticipantTile({
	participant,
	active,
}: {
	participant: Participant;
	active: boolean;
}) {
	const videoRef = useRef<HTMLVideoElement>(null);

	const videoTrack = participant.getTrackPublication(
		Track.Source.Camera,
	)?.videoTrack;
	useEffect(() => {
		const element = videoRef.current;
		if (element === null || videoTrack === undefined) return;
		videoTrack.attach(element);

		return () => {
			videoTrack.detach(element);
		};
	}, [videoTrack]);

	const name = participant.name || participant.identity;

	return (
		<Box
			style={{
				position: "relative",
				aspectRatio: "16 / 9",
				background: "var(--mantine-color-dark-7)",
				borderRadius: 8,
				overflow: "hidden",
				outline: active ? "2px solid var(--mantine-color-green-5)" : undefined,
			}}
		>
			<video
				ref={videoRef}
				autoPlay
				playsInline
				muted={participant.isLocal}
				data-testid={participant.isLocal ? "local-video" : "remote-video"}
				data-encrypted={participant.isEncrypted}
				style={{ width: "100%", height: "100%", objectFit: "cover" }}
			/>
			{videoTrack === undefined && (
				<ThemeIcon
					size={56}
					radius="xl"
					variant="light"
					style={{
						position: "absolute",
						inset: 0,
						margin: "auto",
					}}
				>
					<Avatar size={48} radius="xl">
						{name.slice(0, 1).toUpperCase()}
					</Avatar>
				</ThemeIcon>
			)}
			<Text
				size="xs"
				style={{
					position: "absolute",
					left: 8,
					bottom: 8,
					padding: "2px 6px",
					borderRadius: 4,
					background: "rgba(0,0,0,0.55)",
				}}
			>
				{name}
				{participant.isLocal ? " ·" : ""}
			</Text>
		</Box>
	);
}

// AudioParticipant keeps one remote microphone attached to a hidden audio
// element. It lives outside the full-screen modal, so audio survives
// minimization, the 9-video cap and audio-only mode.
function AudioParticipant({ participant }: { participant: Participant }) {
	const audioRef = useRef<HTMLAudioElement>(null);
	const track = participant.getTrackPublication(
		Track.Source.Microphone,
	)?.audioTrack;

	useEffect(() => {
		const element = audioRef.current;
		if (element === null || track === undefined) return;
		track.attach(element);

		return () => {
			track.detach(element);
		};
	}, [track]);

	return (
		// biome-ignore lint/a11y/useMediaCaption: live call audio has no caption track
		<audio ref={audioRef} autoPlay />
	);
}

// GroupCallAudio renders the remote audio independently of the visual tiles.
// A participant without a video slot, an audio-only call and a minimized
// overlay all keep producing sound.
export function GroupCallAudio({
	participants,
}: {
	participants: Participant[];
}) {
	return (
		<>
			{participants
				.filter((participant) => !participant.isLocal)
				.map((participant) => (
					<AudioParticipant
						key={participant.identity}
						participant={participant}
					/>
				))}
		</>
	);
}

// GroupCallOverlay is the full-screen group call. The grid shows at most nine
// camera feeds; the rest stay as compact audio avatars, which is the v1
// degradation rule.
export function GroupCallOverlay({
	open,
	participants,
	encrypted,
	micEnabled,
	cameraEnabled,
	mediaWarning,
	audioOnly,
	activeSpeakerIds,
	videoParticipantIds,
	onToggleMic,
	onToggleCamera,
	onToggleAudioOnly,
	onLeave,
	onMinimize,
}: Props) {
	const { t } = useTranslation();
	const [listOpen, setListOpen] = useState(false);
	const participantsLabel = t("call.participantsList");
	const visible = new Set(audioOnly ? [] : videoParticipantIds);
	const localParticipant = participants.find(
		(participant) => participant.isLocal,
	);
	const remoteVideo = participants.filter(
		(participant) => !participant.isLocal && visible.has(participant.identity),
	);
	const videoTiles =
		localParticipant === undefined
			? remoteVideo
			: [localParticipant, ...remoteVideo];
	const avatarTiles = participants.filter(
		(participant) => !participant.isLocal && !visible.has(participant.identity),
	);
	const active = new Set(activeSpeakerIds);

	return (
		<Modal
			opened={open}
			onClose={onMinimize}
			fullScreen
			withCloseButton={false}
			closeOnClickOutside={false}
			closeOnEscape={false}
			padding={0}
			styles={{ body: { height: "100%" }, content: { background: "#0b0d10" } }}
		>
			<Stack h="100%" gap="sm" p="sm">
				<Group justify="space-between">
					<Group gap="xs">
						{encrypted ? (
							<Badge color="green" variant="light">
								E2EE
							</Badge>
						) : (
							<Badge color="red" variant="light">
								{t("call.notEncrypted")}
							</Badge>
						)}
						<Text size="sm" c="dimmed">
							{t("call.participants", { count: participants.length })}
						</Text>
					</Group>
					<Group gap={4}>
						<ActionIcon
							variant={audioOnly ? "filled" : "subtle"}
							color={audioOnly ? "green" : "gray"}
							aria-label={t("call.audioOnly")}
							title={t("call.audioOnly")}
							onClick={onToggleAudioOnly}
						>
							<Headphones size={18} />
						</ActionIcon>
						<ActionIcon
							variant="subtle"
							color="gray"
							aria-label={participantsLabel}
							title={participantsLabel}
							onClick={() => setListOpen(true)}
						>
							<Users size={18} />
						</ActionIcon>
						<ActionIcon
							variant="subtle"
							color="gray"
							aria-label={t("call.minimize")}
							onClick={onMinimize}
						>
							<Minimize2 size={18} />
						</ActionIcon>
					</Group>
				</Group>

				<SimpleGrid
					cols={{ base: 1, sm: 2, md: 3 }}
					spacing="xs"
					style={{ flex: 1, alignContent: "center", overflowY: "auto" }}
				>
					{videoTiles.map((participant) => (
						<ParticipantTile
							key={participant.identity}
							participant={participant}
							active={active.has(participant.identity)}
						/>
					))}
				</SimpleGrid>

				{avatarTiles.length > 0 && (
					<Group gap="xs" justify="center">
						{avatarTiles.map((participant) => (
							<Avatar key={participant.identity} radius="xl">
								{(participant.name || participant.identity)
									.slice(0, 1)
									.toUpperCase()}
							</Avatar>
						))}
					</Group>
				)}

				{mediaWarning !== null && (
					<Alert color="yellow" variant="light">
						{t(`call.mediaWarning.${mediaWarning}`)}
					</Alert>
				)}

				<Group justify="center" gap="sm" pb="md">
					<Button
						variant={micEnabled ? "light" : "filled"}
						color={micEnabled ? "gray" : "red"}
						leftSection={micEnabled ? <Mic size={16} /> : <MicOff size={16} />}
						onClick={onToggleMic}
					>
						{micEnabled ? t("call.mute") : t("call.unmute")}
					</Button>
					<Button
						variant={cameraEnabled ? "light" : "filled"}
						color={cameraEnabled ? "gray" : "red"}
						leftSection={
							cameraEnabled ? <Video size={16} /> : <VideoOff size={16} />
						}
						onClick={onToggleCamera}
					>
						{cameraEnabled ? t("call.cameraOff") : t("call.cameraOn")}
					</Button>
					<Button
						color="red"
						leftSection={<PhoneOff size={16} />}
						onClick={onLeave}
					>
						{t("call.hangup")}
					</Button>
				</Group>

				<Modal
					opened={listOpen}
					onClose={() => setListOpen(false)}
					title={participantsLabel}
				>
					<Stack gap="xs">
						{participants.map((participant) => (
							<Group key={participant.identity} justify="space-between">
								<Text size="sm">
									{participant.name || participant.identity}
								</Text>
								<Text size="xs" c="dimmed">
									{participant.isMicrophoneEnabled
										? t("call.micOn")
										: t("call.micOff")}
								</Text>
							</Group>
						))}
					</Stack>
				</Modal>
			</Stack>
		</Modal>
	);
}
