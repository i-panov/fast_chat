import {
	ActionIcon,
	Alert,
	Box,
	Group,
	Modal,
	Stack,
	Text,
	Tooltip,
	VisuallyHidden,
} from "@mantine/core";
import { Headphones, Minimize2, Users } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { CallParticipant } from "../../calls/callParticipants.ts";
import type { CallUiEncryption } from "../../calls/callUi.ts";
import type { MediaWarning } from "../../types/groupCall.ts";
import { CallControls } from "./CallControls.tsx";
import { CallStage } from "./CallStage.tsx";
import { CallEncryptionBadge } from "./CallStatusBadge.tsx";

export interface CallOverlayProps {
	open: boolean;
	title: string;
	participants: CallParticipant[];
	// participantCount can exceed the live list in federation snapshots.
	participantCount?: number;
	preferredVideoIds?: string[];
	encryption: CallUiEncryption;
	micEnabled: boolean;
	cameraEnabled: boolean;
	canToggleCamera?: boolean;
	mediaWarning: MediaWarning;
	audioOnly: boolean;
	// Direct calls have no audio-only mode; hide the headphone control.
	canAudioOnly?: boolean;
	canSwitchCamera: boolean;
	canScreenShare?: boolean;
	screenShareEnabled?: boolean;
	onToggleScreenShare?: () => void;
	localFront: boolean;
	endKind: "hangup" | "leave";
	onToggleMic: () => void;
	onToggleCamera: () => void;
	onToggleAudioOnly: () => void;
	onSwitchCamera?: () => void;
	onEnd: () => void;
	onMinimize: () => void;
}

// CallOverlay is the one full-screen call surface for direct and group calls.
// It owns the chrome (title, encryption, participants, controls); CallStage
// owns the video layout.
export function CallOverlay({
	open,
	title,
	participants,
	participantCount = participants.length,
	preferredVideoIds,
	encryption,
	micEnabled,
	cameraEnabled,
	canToggleCamera = true,
	mediaWarning,
	audioOnly,
	canAudioOnly = true,
	canSwitchCamera,
	canScreenShare = false,
	screenShareEnabled = false,
	onToggleScreenShare,
	localFront,
	endKind,
	onToggleMic,
	onToggleCamera,
	onToggleAudioOnly,
	onSwitchCamera,
	onEnd,
	onMinimize,
}: CallOverlayProps) {
	const { t } = useTranslation();
	const [listOpen, setListOpen] = useState(false);
	const participantsLabel = t("call.participantsList");
	const speaking = participants
		.filter((participant) => participant.isSpeaking)
		.map((participant) => `${participant.name}: ${t("call.speaking")}`)
		.join(", ");

	// The overlay outlives one call (keepMounted for the focus restore), so a
	// list opened in the previous call must not reappear in the next one.
	const minimize = () => {
		setListOpen(false);
		onMinimize();
	};
	const leave = () => {
		setListOpen(false);
		onEnd();
	};

	return (
		<Modal
			opened={open}
			onClose={minimize}
			fullScreen
			// The modal names itself from this title through aria-labelledby.
			// The header is hidden: the visible chrome carries the title.
			title={<VisuallyHidden>{title}</VisuallyHidden>}
			withCloseButton={false}
			// keepMounted keeps the mounted video decoders alive across a
			// minimize: reopening the overlay reattaches the same tracks
			// instead of renegotiating them. The remote audio of a direct
			// call lives outside this modal on purpose (DirectCallAudio in
			// CallSurfaces), so minimizing never drops the sound even when
			// the overlay unmounts its video: sound and decoders are
			// independent tradeoffs, not one flag.
			keepMounted
			closeOnClickOutside={false}
			closeOnEscape={!listOpen}
			trapFocus
			padding={0}
			styles={{
				header: { display: "none" },
				body: { height: "100%" },
				content: { background: "#0b0d10" },
			}}
		>
			<VisuallyHidden aria-live="polite">{speaking}</VisuallyHidden>
			<VisuallyHidden>{t("call.escapeHint")}</VisuallyHidden>
			<Stack h="100%" gap="sm" p="sm">
				<Group justify="space-between" wrap="nowrap">
					<Group gap="xs" wrap="nowrap" style={{ minWidth: 0 }}>
						<CallEncryptionBadge encryption={encryption} />
						<Text size="sm" c="dimmed" truncate>
							{title} · {t("call.participants", { count: participantCount })}
						</Text>
					</Group>
					<Group gap={4} wrap="nowrap">
						{canAudioOnly && (
							<Tooltip label={t("call.audioOnly")}>
								<ActionIcon
									size="lg"
									radius="xl"
									variant={audioOnly ? "filled" : "subtle"}
									color={audioOnly ? "green" : "gray"}
									aria-label={t("call.audioOnly")}
									aria-pressed={audioOnly}
									onClick={onToggleAudioOnly}
								>
									<Headphones size={20} />
								</ActionIcon>
							</Tooltip>
						)}
						<Tooltip label={participantsLabel}>
							<ActionIcon
								size="lg"
								radius="xl"
								variant="subtle"
								color="gray"
								aria-label={participantsLabel}
								onClick={() => setListOpen(true)}
							>
								<Users size={20} />
							</ActionIcon>
						</Tooltip>
						<Tooltip label={t("call.minimize")}>
							<ActionIcon
								size="lg"
								radius="xl"
								variant="subtle"
								color="gray"
								aria-label={t("call.minimize")}
								onClick={minimize}
							>
								<Minimize2 size={20} />
							</ActionIcon>
						</Tooltip>
					</Group>
				</Group>

				<Box style={{ flex: 1, minHeight: 0, display: "flex" }}>
					<CallStage
						participants={participants}
						audioOnly={audioOnly}
						localFront={localFront}
						preferredIds={preferredVideoIds}
					/>
				</Box>

				{mediaWarning !== null && (
					<Alert color="yellow" variant="light">
						{t(`call.mediaWarning.${mediaWarning}`)}
					</Alert>
				)}

				<Group justify="center" pb="md">
					<CallControls
						micEnabled={micEnabled}
						cameraEnabled={cameraEnabled}
						canToggleCamera={canToggleCamera}
						onToggleMic={onToggleMic}
						onToggleCamera={onToggleCamera}
						canSwitchCamera={canSwitchCamera && cameraEnabled}
						onSwitchCamera={onSwitchCamera}
						canScreenShare={canScreenShare}
						screenShareEnabled={screenShareEnabled}
						onToggleScreenShare={onToggleScreenShare}
						onEnd={leave}
						endKind={endKind}
						justify="center"
					/>
				</Group>
			</Stack>

			<Modal
				opened={listOpen}
				onClose={() => setListOpen(false)}
				title={participantsLabel}
			>
				<Stack gap="xs">
					{participants.map((participant) => (
						<Group key={participant.id} justify="space-between">
							<Text size="sm">{participant.name}</Text>
							<Text size="xs" c="dimmed">
								{participant.isMicEnabled ? t("call.micOn") : t("call.micOff")}
							</Text>
						</Group>
					))}
				</Stack>
			</Modal>
		</Modal>
	);
}
