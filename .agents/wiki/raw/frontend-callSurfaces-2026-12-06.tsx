import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
	directParticipants,
	groupParticipants,
} from "../../calls/callParticipants.ts";
import type { ChatPageState } from "../../types/chat.ts";
import { EndedCallNotice } from "../chat/EndedCallNotice.tsx";
import { GroupCallBanner } from "../chat/GroupCallBanner.tsx";
import { IncomingCallSection } from "../chat/IncomingCallOverlay.tsx";
import { CallBar } from "./CallBar.tsx";
import { CallOverlay } from "./CallOverlay.tsx";
import { GroupCallAudio } from "./GroupCallAudio.tsx";
import { useAttachedStream } from "./useAttachedTrack.ts";

// callPanelOpen tells whether a direct call owns the screen: it is ringing
// out or already active.
export function callPanelOpen(s: ChatPageState): boolean {
	return s.call.phase === "outgoing" || s.call.phase === "active";
}

// callPeerNick returns the nick of the other side of the direct call. The
// manager knows it for an incoming call; the chat of the call knows it for an
// outgoing one.
function callPeer(s: ChatPageState): { id: string; name: string } {
	const chat =
		s.chats.find((c) => c.id === s.call.chatId) ??
		s.chats.find((c) => c.members.some((m) => m.id === s.call.peerId));
	const member = chat?.members.find((m) => m.id !== s.user?.id);

	return {
		id: s.call.peerId ?? member?.id ?? "",
		name: s.call.peerNick ?? member?.nick ?? "",
	};
}

export function callPeerNick(s: ChatPageState): string {
	const peer = callPeer(s);

	return peer.name || peer.id;
}

// DirectCallAudio owns the remote audio of a 1-1 call for its whole life.
// Every video element is muted, so the sound never depends on whether the
// overlay is open, minimized or showing an audio-only peer.
function DirectCallAudio({ stream }: { stream: MediaStream | undefined }) {
	const ref = useAttachedStream<HTMLAudioElement>(stream);

	return (
		// biome-ignore lint/a11y/useMediaCaption: hidden remote call audio has no caption track
		<audio ref={ref} autoPlay aria-hidden />
	);
}

function FloatingBar({
	isMobile,
	children,
}: {
	isMobile: boolean;
	children: ReactNode;
}) {
	return (
		<div
			style={{
				position: "fixed",
				left: "50%",
				bottom: isMobile ? 76 : 16,
				transform: "translateX(-50%)",
				// Below Mantine modals (z-index 200): a call bar must not cover
				// a dialog opened by the user.
				zIndex: 150,
				width: "min(520px, calc(100% - 32px))",
			}}
		>
			{children}
		</div>
	);
}

export interface CallOverlaysProps {
	s: ChatPageState;
	groupCallsSupported: boolean;
	isMobile: boolean;
	groupCallMinimized: boolean;
	onMinimizeGroupCall: () => void;
	onRestoreGroupCall: () => void;
	onLeaveGroupCall: () => void;
	callMinimized: boolean;
	onMinimizeCall: () => void;
	onRestoreCall: () => void;
}

// CallOverlays owns every call surface that lives outside the chat column:
// incoming calls, the compact call bars, the shared full-screen CallOverlay
// and the ended notice. Direct and group calls use the same overlay and only
// differ in the participant adapter and the end action.
export function CallOverlays({
	s,
	groupCallsSupported,
	isMobile,
	groupCallMinimized,
	onMinimizeGroupCall,
	onRestoreGroupCall,
	onLeaveGroupCall,
	callMinimized,
	onMinimizeCall,
	onRestoreCall,
}: CallOverlaysProps) {
	const { t } = useTranslation();
	const groupCall = s.groupCall;
	const directOpen = callPanelOpen(s);
	const peerNick = callPeerNick(s);
	const direct = directOpen
		? directParticipants(
				s.call,
				{ id: s.user?.id ?? "", name: s.user?.nick ?? t("call.you") },
				callPeer(s),
			)
		: [];
	const localVideo = (s.call.localStream?.getVideoTracks().length ?? 0) > 0;

	return (
		<>
			<IncomingCallSection s={s} peerNick={peerNick} />

			{directOpen && <DirectCallAudio stream={s.call.remoteStream} />}

			{directOpen && callMinimized && (
				<FloatingBar isMobile={isMobile}>
					<CallBar
						label={t("call.with", { nick: peerNick })}
						participants={direct.length}
						inCall
						onRestore={onRestoreCall}
						onJoin={() => undefined}
						onLeave={() => {
							void s.hangupCall();
						}}
					/>
				</FloatingBar>
			)}

			{directOpen && (
				<CallOverlay
					open={!callMinimized}
					title={t("call.with", { nick: peerNick })}
					participants={direct}
					encryption="transport"
					micEnabled={!s.call.muted}
					cameraEnabled={s.call.cameraOn}
					canToggleCamera={localVideo}
					mediaWarning={null}
					audioOnly={false}
					canAudioOnly={false}
					canSwitchCamera={s.call.canSwitchCamera === true}
					localFront={s.call.facingMode !== "environment"}
					endKind="hangup"
					onToggleMic={s.toggleCallMute}
					onToggleCamera={s.toggleCallCamera}
					onToggleAudioOnly={() => undefined}
					onSwitchCamera={s.switchCallCamera}
					onEnd={() => {
						void s.hangupCall();
					}}
					onMinimize={onMinimizeCall}
				/>
			)}

			{groupCall !== undefined &&
				groupCall.phase === "active" &&
				groupCall.call?.chatId !== s.activeChatId && (
					<FloatingBar isMobile={isMobile}>
						<GroupCallBanner
							state={groupCall}
							activeCall={undefined}
							supported={groupCallsSupported}
							onRestore={() => {
								const callChatId = groupCall.call?.chatId;
								if (callChatId !== undefined) void s.selectChat(callChatId);
								onRestoreGroupCall();
							}}
						/>
					</FloatingBar>
				)}

			{groupCall !== undefined && (
				<GroupCallAudio participants={groupCall.participants} />
			)}

			{groupCall !== undefined && (
				<CallOverlay
					open={groupCall.phase === "active" && !groupCallMinimized}
					title={t("call.inProgress")}
					participants={groupParticipants(groupCall.participants)}
					participantCount={Math.max(
						groupCall.participants.length,
						groupCall.call?.participantCount ?? 0,
					)}
					preferredVideoIds={groupCall.videoParticipantIds}
					encryption={groupCall.encrypted ? "e2ee" : "none"}
					micEnabled={groupCall.micEnabled}
					cameraEnabled={groupCall.cameraEnabled}
					mediaWarning={groupCall.mediaWarning}
					audioOnly={groupCall.audioOnly}
					canSwitchCamera={groupCall.canSwitchCamera === true}
					localFront={groupCall.facingMode !== "environment"}
					endKind="leave"
					onToggleMic={() => {
						void groupCall.setMicEnabled(!groupCall.micEnabled);
					}}
					onToggleCamera={() => {
						void groupCall.setCameraEnabled(!groupCall.cameraEnabled);
					}}
					onToggleAudioOnly={() => {
						void groupCall.toggleAudioOnly();
					}}
					onSwitchCamera={() => {
						void groupCall.switchCamera?.();
					}}
					onEnd={onLeaveGroupCall}
					onMinimize={onMinimizeGroupCall}
				/>
			)}

			{s.call.phase === "ended" &&
				(s.call.chatId === undefined || s.call.chatId === s.activeChatId) && (
					<div style={{ padding: "8px 16px" }}>
						<EndedCallNotice
							reason={s.call.reason}
							callRole={s.call.role}
							peerNick={peerNick || t("call.unknownPeer")}
							onDismiss={s.dismissCall}
						/>
					</div>
				)}
		</>
	);
}
