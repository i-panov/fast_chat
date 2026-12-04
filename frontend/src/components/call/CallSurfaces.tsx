import { Paper } from "@mantine/core";
import { useTranslation } from "react-i18next";
import type { ChatPageState } from "../../types/chat.ts";
import { ActiveCallOverlay } from "../chat/ActiveCallOverlay.tsx";
import { EndedCallNotice } from "../chat/EndedCallNotice.tsx";
import { GroupCallBanner } from "../chat/GroupCallBanner.tsx";
import { GroupCallAudio, GroupCallOverlay } from "../chat/GroupCallOverlay.tsx";
import { IncomingCallSection } from "../chat/IncomingCallOverlay.tsx";
import { PANEL_BACKGROUND, PANEL_BORDER } from "./callPanelStyles.ts";

// callPanelOpen tells whether the panel of the direct call is shown: the call
// is going on, either way round.
export function callPanelOpen(s: ChatPageState): boolean {
	return s.call.phase === "outgoing" || s.call.phase === "active";
}

// callPeerNick returns the nick of the other side of the direct call. The
// manager knows it for an incoming call; the chat of the call knows it for an
// outgoing one.
export function callPeerNick(s: ChatPageState): string {
	if (s.call.peerNick) return s.call.peerNick;

	// The chat of the call knows the other side: the caller knows the chat
	// of the call, the callee knows the peer of it.
	const chat =
		s.chats.find((c) => c.id === s.call.chatId) ??
		s.chats.find((c) => c.members.some((m) => m.id === s.call.peerId));
	const peer = chat?.members.find((m) => m.id !== s.user?.id);

	return peer?.nick ?? s.call.peerId ?? "";
}

// DirectCallPanel is the side panel of a 1-1 call. It stays inside the flex
// row of the page, so the desktop layout keeps the chat and the call side by
// side.
export function DirectCallPanel({
	s,
	isMobile,
}: {
	s: ChatPageState;
	isMobile: boolean;
}) {
	if (!callPanelOpen(s)) return null;

	return (
		<Paper
			component="aside"
			style={
				isMobile
					? {
							position: "fixed",
							inset: "48px 0 0",
							zIndex: 300,
							borderRadius: 0,
							background: PANEL_BACKGROUND,
							padding: 8,
							overflowY: "auto",
						}
					: {
							width: "300px",
							minWidth: "300px",
							borderRadius: 0,
							borderLeft: PANEL_BORDER,
							background: PANEL_BACKGROUND,
							padding: 8,
							overflowY: "auto",
						}
			}
		>
			<ActiveCallOverlay
				open
				peerNick={callPeerNick(s)}
				localStream={s.call.localStream}
				remoteStream={s.call.remoteStream}
				muted={s.call.muted}
				cameraOn={s.call.cameraOn}
				onToggleMute={s.toggleCallMute}
				onToggleCamera={s.toggleCallCamera}
				onHangup={() => {
					void s.hangupCall();
				}}
			/>
		</Paper>
	);
}

export interface CallOverlaysProps {
	s: ChatPageState;
	groupCallsSupported: boolean;
	groupCallsEnabled: boolean;
	isMobile: boolean;
	groupCallMinimized: boolean;
	onMinimizeGroupCall: () => void;
	onRestoreGroupCall: () => void;
	onLeaveGroupCall: () => void;
}

// CallOverlays owns every call surface that lives outside the chat column:
// the incoming window, the global group-call bar, the group audio (which must
// stay outside the modal), the full-screen group call and the ended notice.
export function CallOverlays({
	s,
	groupCallsSupported,
	groupCallsEnabled,
	isMobile,
	groupCallMinimized,
	onMinimizeGroupCall,
	onRestoreGroupCall,
	onLeaveGroupCall,
}: CallOverlaysProps) {
	const { t } = useTranslation();
	const groupCall = s.groupCall;

	return (
		<>
			<IncomingCallSection s={s} peerNick={callPeerNick(s)} />
			{groupCall !== undefined &&
				groupCall.phase === "active" &&
				groupCall.call?.chatId !== s.activeChatId && (
					<div
						style={{
							position: "fixed",
							left: "50%",
							bottom: isMobile ? 76 : 16,
							transform: "translateX(-50%)",
							// Below Mantine modals (z-index 200): a call bar
							// must not cover a dialog opened by the user.
							zIndex: 150,
							width: "min(520px, calc(100% - 32px))",
						}}
					>
						<GroupCallBanner
							state={groupCall}
							activeCall={undefined}
							supported={groupCallsSupported}
							enabled={groupCallsEnabled}
							onRestore={() => {
								const callChatId = groupCall.call?.chatId;
								if (callChatId !== undefined) void s.selectChat(callChatId);
								onRestoreGroupCall();
							}}
						/>
					</div>
				)}
			{groupCall !== undefined && (
				<GroupCallAudio participants={groupCall.participants} />
			)}
			{groupCall !== undefined && (
				<GroupCallOverlay
					open={groupCall.phase === "active" && !groupCallMinimized}
					participants={groupCall.participants}
					encrypted={groupCall.encrypted}
					micEnabled={groupCall.micEnabled}
					cameraEnabled={groupCall.cameraEnabled}
					mediaWarning={groupCall.mediaWarning}
					audioOnly={groupCall.audioOnly}
					activeSpeakerIds={groupCall.activeSpeakerIds}
					videoParticipantIds={groupCall.videoParticipantIds}
					onToggleAudioOnly={() => {
						void groupCall.toggleAudioOnly();
					}}
					onToggleMic={() => {
						void groupCall.setMicEnabled(!groupCall.micEnabled);
					}}
					onToggleCamera={() => {
						void groupCall.setCameraEnabled(!groupCall.cameraEnabled);
					}}
					onMinimize={onMinimizeGroupCall}
					onLeave={onLeaveGroupCall}
				/>
			)}
			{s.call.phase === "ended" &&
				(s.call.chatId === undefined || s.call.chatId === s.activeChatId) && (
					<div style={{ padding: "8px 16px" }}>
						<EndedCallNotice
							reason={s.call.reason}
							callRole={s.call.role}
							peerNick={callPeerNick(s) || t("call.unknownPeer")}
							onDismiss={s.dismissCall}
						/>
					</div>
				)}
		</>
	);
}
