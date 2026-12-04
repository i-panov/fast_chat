import {
	ActionIcon,
	Alert,
	Avatar,
	Box,
	Group,
	Modal,
	SimpleGrid,
	Stack,
	Text,
	ThemeIcon,
	VisuallyHidden,
} from "@mantine/core";
import { type Participant, Track } from "livekit-client";
import { Headphones, Minimize2, Users } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { fromGroupCall } from "../../calls/callUi.ts";
import type { MediaWarning } from "../../types/groupCall.ts";
import { CallControls } from "../call/CallControls.tsx";
import { CallEncryptionBadge } from "../call/CallStatusBadge.tsx";
import { useAttachedTrack } from "../call/useAttachedTrack.ts";
import { VideoSurface } from "../call/VideoSurface.tsx";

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
	const videoTrack = participant.getTrackPublication(
		Track.Source.Camera,
	)?.videoTrack;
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
			<VideoSurface
				track={videoTrack}
				muted={participant.isLocal}
				label={name}
				testId={participant.isLocal ? "local-video" : "remote-video"}
				encrypted={participant.isEncrypted}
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
			</Text>
		</Box>
	);
}

// AudioParticipant keeps one remote microphone attached to a hidden audio
// element. It lives outside the full-screen modal, so audio survives
// minimization, the 9-video cap and audio-only mode.
function AudioParticipant({ participant }: { participant: Participant }) {
	const track = participant.getTrackPublication(
		Track.Source.Microphone,
	)?.audioTrack;
	const ref = useAttachedTrack<HTMLAudioElement>(track);

	return (
		// biome-ignore lint/a11y/useMediaCaption: live call audio has no caption track
		<audio ref={ref} autoPlay />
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
	const ui = fromGroupCall({
		phase: "active",
		call: null,
		participants,
		micEnabled,
		cameraEnabled,
		encrypted,
	});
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
	const speaking = participants
		.filter((participant) => active.has(participant.identity))
		.map(
			(participant) =>
				`${participant.name || participant.identity}: ${t("call.speaking")}`,
		)
		.join(", ");
	const minimize = () => {
		setListOpen(false);
		onMinimize();
	};
	const leave = () => {
		setListOpen(false);
		onLeave();
	};

	return (
		<Modal
			opened={open}
			onClose={minimize}
			fullScreen
			withCloseButton={false}
			closeOnClickOutside={false}
			closeOnEscape={!listOpen}
			trapFocus
			padding={0}
			styles={{ body: { height: "100%" }, content: { background: "#0b0d10" } }}
		>
			<VisuallyHidden>{t("call.escapeHint")}</VisuallyHidden>
			<VisuallyHidden aria-live="polite">{speaking}</VisuallyHidden>
			<Stack h="100%" gap="sm" p="sm">
				<Group justify="space-between">
					<Group gap="xs">
						<CallEncryptionBadge encryption={ui.encryption} />
						<Text size="sm" c="dimmed">
							{t("call.participants", { count: ui.participantCount })}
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
							title={t("call.minimize")}
							onClick={minimize}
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
					<CallControls
						micEnabled={ui.micEnabled}
						cameraEnabled={ui.cameraEnabled}
						onToggleMic={onToggleMic}
						onToggleCamera={onToggleCamera}
						onEnd={leave}
						endKind="leave"
						justify="center"
					/>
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
