import { ActionIcon, Group, Tooltip } from "@mantine/core";
import {
	Mic,
	MicOff,
	PhoneOff,
	ScreenShare,
	SwitchCamera,
	Video,
	VideoOff,
} from "lucide-react";
import { useTranslation } from "react-i18next";

export interface CallControlsProps {
	micEnabled: boolean;
	cameraEnabled: boolean;
	// canToggleCamera is false when the device has no video track to toggle.
	canToggleCamera?: boolean;
	onToggleMic: () => void;
	onToggleCamera: () => void;
	canSwitchCamera?: boolean;
	onSwitchCamera?: () => void;
	canScreenShare?: boolean;
	screenShareEnabled?: boolean;
	onToggleScreenShare?: () => void;
	onEnd: () => void;
	// endKind names what the red button does. A direct call is hung up; a
	// group call is left.
	endKind?: "hangup" | "leave";
	justify?: "flex-start" | "center";
}

// CallControls is the compact icon row shared by the 1-1 and group call
// overlays. Labels live in aria-label and the desktop tooltip; the call
// surface itself stays icon-only on small screens.
export function CallControls({
	micEnabled,
	cameraEnabled,
	canToggleCamera = true,
	onToggleMic,
	onToggleCamera,
	canSwitchCamera = false,
	onSwitchCamera,
	canScreenShare = false,
	screenShareEnabled = false,
	onToggleScreenShare,
	onEnd,
	endKind = "hangup",
	justify = "flex-start",
}: CallControlsProps) {
	const { t } = useTranslation();
	const micLabel = micEnabled ? t("call.mute") : t("call.unmute");
	const cameraLabel = cameraEnabled ? t("call.cameraOff") : t("call.cameraOn");
	const endLabel = endKind === "leave" ? t("call.leave") : t("call.hangup");
	const screenLabel = screenShareEnabled
		? t("call.screenShareOff")
		: t("call.screenShareOn");

	return (
		<Group justify={justify} gap="sm">
			<Tooltip label={micLabel}>
				<ActionIcon
					size="xl"
					radius="xl"
					variant={micEnabled ? "light" : "filled"}
					color={micEnabled ? "gray" : "red"}
					aria-label={micLabel}
					aria-pressed={!micEnabled}
					onClick={onToggleMic}
				>
					{micEnabled ? <Mic size={22} /> : <MicOff size={22} />}
				</ActionIcon>
			</Tooltip>
			{canToggleCamera && (
				<Tooltip label={cameraLabel}>
					<ActionIcon
						size="xl"
						radius="xl"
						variant={cameraEnabled ? "light" : "filled"}
						color={cameraEnabled ? "gray" : "red"}
						aria-label={cameraLabel}
						aria-pressed={!cameraEnabled}
						onClick={onToggleCamera}
					>
						{cameraEnabled ? <Video size={22} /> : <VideoOff size={22} />}
					</ActionIcon>
				</Tooltip>
			)}
			{canScreenShare && onToggleScreenShare !== undefined && (
				<Tooltip label={screenLabel}>
					<ActionIcon
						size="xl"
						radius="xl"
						variant={screenShareEnabled ? "filled" : "light"}
						color={screenShareEnabled ? "green" : "gray"}
						aria-label={screenLabel}
						aria-pressed={screenShareEnabled}
						onClick={onToggleScreenShare}
					>
						<ScreenShare size={22} />
					</ActionIcon>
				</Tooltip>
			)}
			{canSwitchCamera && onSwitchCamera !== undefined && (
				<Tooltip label={t("call.switchCamera")}>
					<ActionIcon
						size="xl"
						radius="xl"
						variant="light"
						color="gray"
						aria-label={t("call.switchCamera")}
						onClick={onSwitchCamera}
					>
						<SwitchCamera size={22} />
					</ActionIcon>
				</Tooltip>
			)}
			<Tooltip label={endLabel}>
				<ActionIcon
					size="xl"
					radius="xl"
					variant="filled"
					color="red"
					aria-label={endLabel}
					onClick={onEnd}
				>
					<PhoneOff size={22} />
				</ActionIcon>
			</Tooltip>
		</Group>
	);
}
