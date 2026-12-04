import { Group, Paper, Stack, Text } from "@mantine/core";
import { useTranslation } from "react-i18next";
import { fromDirectCall } from "../../calls/callUi.ts";
import { CallControls } from "../call/CallControls.tsx";
import { CallEncryptionBadge } from "../call/CallStatusBadge.tsx";
import { VideoSurface } from "../call/VideoSurface.tsx";

interface Props {
	open: boolean;
	peerNick: string;
	localStream: MediaStream | undefined;
	remoteStream: MediaStream | undefined;
	muted: boolean;
	cameraOn: boolean;
	onToggleMute: () => void;
	onToggleCamera: () => void;
	onHangup: () => void;
}

// ActiveCallOverlay is the panel of the call that is going on: the media of
// the other side, the own preview and the buttons of the call.
export function ActiveCallOverlay({
	open,
	peerNick,
	localStream,
	remoteStream,
	muted,
	cameraOn,
	onToggleMute,
	onToggleCamera,
	onHangup,
}: Props) {
	const { t } = useTranslation();

	if (!open) return null;

	const ui = fromDirectCall({
		phase: "active",
		peerNick,
		localStream,
		muted,
		cameraOn,
	});

	return (
		<Paper p="md" withBorder>
			<Stack>
				<Group justify="space-between" wrap="nowrap">
					<Text fw={600}>{t("call.with", { nick: peerNick })}</Text>
					<CallEncryptionBadge encryption={ui.encryption} />
				</Group>
				<VideoSurface
					stream={remoteStream}
					label={t("call.remoteVideo")}
					style={{ height: "auto", borderRadius: 8 }}
				/>
				{cameraOn && (
					<div style={{ width: "40%" }}>
						<VideoSurface
							stream={localStream}
							muted
							mirrored
							label={t("call.localVideo")}
							style={{ height: "auto", borderRadius: 8 }}
						/>
					</div>
				)}
				<CallControls
					micEnabled={ui.micEnabled}
					cameraEnabled={ui.cameraEnabled}
					canToggleCamera={ui.canToggleCamera}
					onToggleMic={onToggleMute}
					onToggleCamera={onToggleCamera}
					onEnd={onHangup}
				/>
			</Stack>
		</Paper>
	);
}
