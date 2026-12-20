import type { groupCallAvailability } from "@fastchat/shared/calls/groupCallAvailability";
import type { Location as ApiLocation, Chat } from "@fastchat/shared/types/api";
import { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import type { MobileCall } from "../../../app/hooks/call/useMobileCall.ts";
import type { useMobileGroupCall } from "../../../app/hooks/call/useMobileGroupCall.ts";
import type { ChatComposerState } from "../../../app/hooks/useChatComposerState.ts";
import type { ChatMessage } from "../../../app/hooks/useLiveData.ts";
import type { useMobileMessageActions } from "../../../app/hooks/useMobileMessageActions.ts";
import { useI18n } from "../../../i18n/store.ts";
import type { MobilePlatform } from "../../../platform/runtime.ts";
import { GroupCallBanner } from "../../call/GroupCallBanner.tsx";
import { IncomingCallBanner } from "../../call/IncomingCallBanner.tsx";
import { ChatComposer } from "../ChatComposer.tsx";
import { ForwardModal } from "../ForwardModal.tsx";
import { LocationModal } from "../LocationModal.tsx";
import {
	CameraCaptureModal,
	type CapturedMedia,
} from "../media/CameraCaptureModal.tsx";
import { SelectedMessageActions } from "../SelectedMessageActions.tsx";

function ChatModals(props: {
	locationOpen: boolean;
	onCloseLocation: () => void;
	onPickLocation: (location: ApiLocation) => void;
	cameraOpen: boolean;
	onCloseCamera: () => void;
	onCapture: (media: CapturedMedia) => void | Promise<void>;
	platform: MobilePlatform;
	userId: string;
	forwarding: ChatMessage | null;
	onCloseForward: () => void;
	onForward: (targetChatId: string) => Promise<boolean>;
}) {
	return (
		<>
			<LocationModal
				visible={props.locationOpen}
				onClose={props.onCloseLocation}
				onPick={props.onPickLocation}
			/>
			<CameraCaptureModal
				visible={props.cameraOpen}
				onClose={props.onCloseCamera}
				onCapture={props.onCapture}
			/>
			<ForwardModal
				visible={props.forwarding !== null}
				platform={props.platform}
				userId={props.userId}
				onClose={props.onCloseForward}
				onForward={props.onForward}
			/>
		</>
	);
}

export interface ChatBottomProps {
	chat: Chat;
	platform: MobilePlatform;
	token: string;
	userId: string;
	composer: ChatComposerState;
	actions: ReturnType<typeof useMobileMessageActions>;
	groupCall: ReturnType<typeof useMobileGroupCall>;
	groupAvailable: ReturnType<typeof groupCallAvailability>;
	groupInCall: boolean;
	groupCallMinimized: boolean;
	onRestoreGroupCall: () => void;
	canPost: boolean;
	typingText: string | null;
	onTyping?: (chatId: string, active: boolean) => void;
	selectedId: string | null;
	messages: ChatMessage[];
	threadsByParent: Map<
		string,
		{ id: string; parentMessageId: string; messageCount: number }
	>;
	onOpenThread: (message: ChatMessage) => void;
	onStartSelection?: (messageId?: string) => void;
	onCloseSelected: () => void;
	onChatUpdated?: (chat: Chat) => void;
	call?: MobileCall;
	callMinimized?: boolean;
	onRestoreCall?: () => void;
	incomingSnoozed?: boolean;
	onRestoreIncoming?: () => void;
}

export function ChatBottom(props: ChatBottomProps) {
	const { t } = useI18n();
	const [locationOpen, setLocationOpen] = useState(false);
	const [cameraOpen, setCameraOpen] = useState(false);
	const { chat, composer, actions, groupCall } = props;
	const selectedMessage =
		props.selectedId === null
			? null
			: (props.messages.find((message) => message.id === props.selectedId) ??
				null);
	const canCreateThread =
		selectedMessage !== null &&
		selectedMessage.status === "sent" &&
		!props.threadsByParent.has(selectedMessage.id);

	return (
		<>
			<SelectedMessageActions
				message={selectedMessage}
				chat={chat}
				userId={props.userId}
				token={props.token}
				composer={composer}
				actions={actions}
				canCreateThread={canCreateThread}
				onCreateThread={() => {
					if (selectedMessage === null) return;
					props.onCloseSelected();
					props.onOpenThread(selectedMessage);
				}}
				onStartSelection={props.onStartSelection}
				onClose={props.onCloseSelected}
				onChatUpdated={props.onChatUpdated}
			/>
			{composer.error !== null ? (
				<Text style={styles.error}>{composer.error}</Text>
			) : null}
			{props.call !== undefined &&
			props.incomingSnoozed === true &&
			props.call.state.phase === "incoming" ? (
				<IncomingCallBanner
					call={props.call}
					onRestore={props.onRestoreIncoming}
				/>
			) : null}
			{props.call !== undefined &&
			props.callMinimized === true &&
			(props.call.state.phase === "active" ||
				props.call.state.phase === "outgoing") ? (
				<View style={styles.callBar}>
					<Text style={styles.callBarText} numberOfLines={1}>
						{t("call.inProgress")}
						{props.call.state.peerNick !== undefined
							? ` · ${props.call.state.peerNick}`
							: ""}
					</Text>
					{props.onRestoreCall !== undefined ? (
						<Pressable
							testID="call-restore"
							style={styles.callBarButton}
							accessibilityLabel={t("call.return")}
							onPress={props.onRestoreCall}
						>
							<Text style={styles.callBarButtonText}>{t("call.return")}</Text>
						</Pressable>
					) : null}
					<Pressable
						testID="call-bar-hangup"
						style={[styles.callBarButton, styles.callBarHangup]}
						accessibilityLabel={t("call.hangup")}
						onPress={() => {
							void props.call?.hangup();
						}}
					>
						<Text style={styles.callBarButtonText}>{t("call.hangup")}</Text>
					</Pressable>
				</View>
			) : null}
			{chat.type === "group" &&
			(groupCall.call === null || groupCall.call.chatId === chat.id) &&
			(groupCall.phase !== "active" || props.groupCallMinimized) ? (
				<GroupCallBanner
					state={groupCall}
					activeCall={groupCall.activeCall ?? chat.activeGroupCall}
					enabled={props.groupAvailable.available || props.groupInCall}
					configReady={groupCall.configLoaded}
					onRestore={props.onRestoreGroupCall}
				/>
			) : null}
			{props.canPost ? (
				<ChatComposer
					text={composer.text}
					onChangeText={composer.handleTextChange}
					onSend={() => {
						void composer.send();
					}}
					sending={composer.sending}
					placeholder={t("input.placeholder")}
					editing={composer.editing !== null}
					onCancelEdit={composer.cancelEdit}
					replyTo={composer.replyTo}
					onCancelReply={composer.cancelReply}
					typingText={props.typingText}
					onBlur={() => props.onTyping?.(chat.id, false)}
					onAttachLocation={() => setLocationOpen(true)}
					pendingLocation={composer.pendingLocation}
					onClearLocation={() => composer.setPendingLocation(null)}
					pendingFiles={composer.pendingFiles}
					onPickFiles={(kind) => {
						void composer.pickFiles(kind);
					}}
					onRemoveFile={composer.removePendingFile}
					onAddLocalFile={(file) => composer.addLocalFiles([file])}
					onOpenCamera={() => setCameraOpen(true)}
					onRecordError={composer.setError}
					editingFiles={composer.editingFiles}
					editingLocation={composer.editingLocation}
					onRemoveEditingFile={composer.removeEditingFile}
					onRemoveEditingLocation={composer.removeEditingLocation}
					canSend={composer.canSend}
				/>
			) : (
				<Text style={styles.readOnly}>
					{t("Only channel admins can post here.")}
				</Text>
			)}
			<ChatModals
				locationOpen={locationOpen}
				onCloseLocation={() => setLocationOpen(false)}
				onPickLocation={(location) => composer.setPendingLocation(location)}
				cameraOpen={cameraOpen}
				onCloseCamera={() => setCameraOpen(false)}
				onCapture={(media) => composer.addLocalFiles([media])}
				platform={props.platform}
				userId={props.userId}
				forwarding={composer.forwarding}
				onCloseForward={() => composer.setForwarding(null)}
				onForward={async (targetChatId) => {
					const target = composer.forwarding;
					if (target === null) return false;
					return actions.forward(target, targetChatId);
				}}
			/>
		</>
	);
}

const styles = StyleSheet.create({
	callBar: {
		flexDirection: "row",
		alignItems: "center",
		gap: 8,
		backgroundColor: "#1f2430",
		borderTopWidth: 1,
		borderTopColor: "#2c2e33",
		paddingHorizontal: 12,
		paddingVertical: 8,
	},
	callBarText: { color: "#f1f3f5", fontSize: 13, fontWeight: "600", flex: 1 },
	callBarButton: {
		backgroundColor: "#2c2e33",
		borderRadius: 8,
		paddingHorizontal: 9,
		paddingVertical: 6,
	},
	callBarHangup: { backgroundColor: "#e03131" },
	callBarButtonText: { color: "#fff", fontSize: 11, fontWeight: "600" },
	error: { color: "#ff8a8a", fontSize: 12, paddingHorizontal: 12 },
	readOnly: {
		color: "#8f98ab",
		fontSize: 13,
		textAlign: "center",
		padding: 14,
		borderTopWidth: 1,
		borderTopColor: "#222632",
	},
});
