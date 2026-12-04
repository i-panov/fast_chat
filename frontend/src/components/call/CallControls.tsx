import { Button, Group } from "@mantine/core";
import { Mic, MicOff, PhoneOff, Video, VideoOff } from "lucide-react";
import { useTranslation } from "react-i18next";

export interface CallControlsProps {
	micEnabled: boolean;
	cameraEnabled: boolean;
	// canToggleCamera is false when the device has no video track to toggle.
	canToggleCamera?: boolean;
	onToggleMic: () => void;
	onToggleCamera: () => void;
	onEnd: () => void;
	// endKind names what the red button does. A direct call is hung up; a
	// group call can only be left, because no participant can end it for
	// everyone.
	endKind?: "hangup" | "leave";
	justify?: "flex-start" | "center";
}

// CallControls is the microphone, camera and hang-up row shared by the 1-1
// panel and the group-call overlay. The icon and the state-dependent label
// live here once, so both surfaces behave the same way.
export function CallControls({
	micEnabled,
	cameraEnabled,
	canToggleCamera = true,
	onToggleMic,
	onToggleCamera,
	onEnd,
	endKind = "hangup",
	justify = "flex-start",
}: CallControlsProps) {
	const { t } = useTranslation();

	return (
		<Group justify={justify} gap="sm">
			<Button
				variant={micEnabled ? "light" : "filled"}
				color={micEnabled ? "gray" : "red"}
				leftSection={micEnabled ? <Mic size={16} /> : <MicOff size={16} />}
				onClick={onToggleMic}
			>
				{micEnabled ? t("call.mute") : t("call.unmute")}
			</Button>
			{canToggleCamera && (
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
			)}
			<Button color="red" leftSection={<PhoneOff size={16} />} onClick={onEnd}>
				{endKind === "leave" ? t("call.leave") : t("call.hangup")}
			</Button>
		</Group>
	);
}
