import type { groupCallAvailability } from "@fastchat/shared/calls/groupCallAvailability";
import { canPinChat } from "@fastchat/shared/chat/permissions";
import type { Location as ApiLocation, Chat } from "@fastchat/shared/types/api";
import { useState } from "react";
import { StyleSheet, Text } from "react-native";
import type { MobileCall } from "../../../app/hooks/call/useMobileCall.ts";
import type { useMobileGroupCall } from "../../../app/hooks/call/useMobileGroupCall.ts";
import type { ChatComposerState } from "../../../app/hooks/useChatComposerState.ts";
import type { ChatMessage } from "../../../app/hooks/useLiveData.ts";
import type { useMobileMessageActions } from "../../../app/hooks/useMobileMessageActions.ts";
import { useI18n } from "../../../i18n/store.ts";
import type { MobilePlatform } from "../../../platform/runtime.ts";
import { colors, fontSizes, spacing } from "../../../platform/theme.ts";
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
	sourceEncrypted: boolean;
	sourceText?: string;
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
				sourceEncrypted={props.sourceEncrypted}
				sourceText={props.sourceText}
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
	title: string;
	onJoinGroupCall: () => void;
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
				canPin={canPinChat(chat, props.userId)}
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
			{chat.type === "group" &&
			(groupCall.call === null || groupCall.call.chatId === chat.id) &&
			groupCall.phase !== "active" ? (
				<GroupCallBanner
					state={groupCall}
					activeCall={chat.activeGroupCall}
					enabled={props.groupAvailable.available || props.groupInCall}
					configReady={groupCall.configLoaded}
					onJoin={props.onJoinGroupCall}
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
				sourceEncrypted={composer.forwarding?.encrypted === true}
				sourceText={composer.forwarding?.text}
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
	error: {
		color: colors.dangerSoft,
		fontSize: fontSizes.sm,
		paddingHorizontal: spacing.md,
	},
	readOnly: {
		color: colors.mutedSoft,
		fontSize: fontSizes.sm,
		textAlign: "center",
		padding: spacing.lg,
		borderTopWidth: 1,
		borderTopColor: colors.borderSoft,
	},
});
