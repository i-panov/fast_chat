import {
	ActionIcon,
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
	Mic,
	MicOff,
	Minimize2,
	PhoneOff,
	Video,
	VideoOff,
} from "lucide-react";
import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";

interface Props {
	open: boolean;
	participants: Participant[];
	encrypted: boolean;
	micEnabled: boolean;
	cameraEnabled: boolean;
	onToggleMic: () => void;
	onToggleCamera: () => void;
	onLeave: () => void;
	onMinimize: () => void;
}

// ParticipantTile renders one camera feed, or the avatar when the camera is
// off. The audio element is separate: a video element muted by autoplay rules
// must not silence the call.
function ParticipantTile({ participant }: { participant: Participant }) {
	const videoRef = useRef<HTMLVideoElement>(null);
	const audioRef = useRef<HTMLAudioElement>(null);

	const videoTrack = participant.getTrackPublication(
		Track.Source.Camera,
	)?.videoTrack;
	const audioTrack = participant.getTrackPublication(
		Track.Source.Microphone,
	)?.audioTrack;

	useEffect(() => {
		const element = videoRef.current;
		if (element === null || videoTrack === undefined) return;
		videoTrack.attach(element);

		return () => {
			videoTrack.detach(element);
		};
	}, [videoTrack]);

	useEffect(() => {
		const element = audioRef.current;
		// Playing the local microphone back would echo; the element is only
		// for remote participants.
		if (element === null || audioTrack === undefined || participant.isLocal)
			return;
		audioTrack.attach(element);

		return () => {
			audioTrack.detach(element);
		};
	}, [audioTrack, participant.isLocal]);

	const name = participant.name || participant.identity;

	return (
		<Box
			style={{
				position: "relative",
				aspectRatio: "16 / 9",
				background: "var(--mantine-color-dark-7)",
				borderRadius: 8,
				overflow: "hidden",
			}}
			data-testid={participant.isLocal ? "local-video" : "remote-video"}
		>
			<video
				ref={videoRef}
				autoPlay
				playsInline
				muted={participant.isLocal}
				style={{ width: "100%", height: "100%", objectFit: "cover" }}
			/>
			{/* biome-ignore lint/a11y/useMediaCaption: live call audio has no caption track */}
			<audio ref={audioRef} autoPlay />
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

// GroupCallOverlay is the full-screen group call. The grid shows at most nine
// camera feeds; the rest stay as compact audio avatars, which is the v1
// degradation rule.
export function GroupCallOverlay({
	open,
	participants,
	encrypted,
	micEnabled,
	cameraEnabled,
	onToggleMic,
	onToggleCamera,
	onLeave,
	onMinimize,
}: Props) {
	const { t } = useTranslation();
	const videoTiles = participants.slice(0, 9);
	const audioOnly = participants.slice(9);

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
						{encrypted && (
							<Badge color="green" variant="light">
								E2EE
							</Badge>
						)}
						<Text size="sm" c="dimmed">
							{t("call.participants", { count: participants.length })}
						</Text>
					</Group>
					<ActionIcon
						variant="subtle"
						color="gray"
						aria-label={t("call.minimize")}
						onClick={onMinimize}
					>
						<Minimize2 size={18} />
					</ActionIcon>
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
						/>
					))}
				</SimpleGrid>

				{audioOnly.length > 0 && (
					<Group gap="xs" justify="center">
						{audioOnly.map((participant) => (
							<Avatar key={participant.identity} radius="xl">
								{(participant.name || participant.identity)
									.slice(0, 1)
									.toUpperCase()}
							</Avatar>
						))}
					</Group>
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
			</Stack>
		</Modal>
	);
}
