// The page composes every chat surface from chat/ components and the
// useChatPageState hook; route wiring stays here.

import {
	Button,
	Center,
	Group,
	Modal,
	Paper,
	Stack,
	Text,
} from "@mantine/core";
import { useMediaQuery } from "@mantine/hooks";
import { useTranslation } from "react-i18next";
import { AccountSwitcher } from "../AccountSwitcher.tsx";
import { GroupCallManager } from "../calls/groupCallManager.ts";
import { CallOverlays } from "../components/call/CallSurfaces.tsx";
import { ActiveChatView } from "../components/chat/ActiveChatView.tsx";
import { AppHeader } from "../components/chat/AppHeader.tsx";
import { AudioPlayerBar } from "../components/chat/AudioPlayerBar.tsx";
import { BackupSetupGate } from "../components/chat/BackupSetupGate.tsx";
import { ChannelSettingsModal } from "../components/chat/ChannelSettingsModal.tsx";
import { ChatSidebar } from "../components/chat/ChatSidebar.tsx";
import { CreateChannelModal } from "../components/chat/CreateChannelModal.tsx";
import { CreateGroupModal } from "../components/chat/CreateGroupModal.tsx";
import { GroupSettingsModal } from "../components/chat/GroupSettingsModal.tsx";
import { LocationPickerModal } from "../components/chat/LocationPickerModal.tsx";
import { MessageSearchModal } from "../components/chat/MessageSearchModal.tsx";
import { MultiDeviceKeyModal } from "../components/chat/MultiDeviceKeyModal.tsx";
import { PendingChatView } from "../components/chat/PendingChatView.tsx";
import { RecoveryModal } from "../components/chat/RecoveryModal.tsx";
import { ThreadView } from "../components/chat/ThreadView.tsx";
import { ErrorBoundary } from "../components/ErrorBoundary.tsx";
import ChatContext from "../context/ChatContext.tsx";
import { useChatPage } from "../hooks/useChatInteraction.ts";
import { useChatPageState } from "../hooks/useChatPageState.ts";
import { chatTitle } from "../utils/chat.ts";

// Reading the jump target through helpers keeps the branch count of the page
// component in check (the compiler counts optional chaining and ??).
function scrollTargetId(
	target: { messageId: string; nonce: number } | null,
): string | null {
	return target?.messageId ?? null;
}

function scrollTargetNonce(
	target: { messageId: string; nonce: number } | null,
): number | undefined {
	return target?.nonce;
}

// eslint-disable-next-line max-lines-per-function, complexity -- the page owns layout, routing, calls and security gates until it is decomposed.
export function ChatPage() {
	const s = useChatPage();
	const { t } = useTranslation();
	const isMobile = useMediaQuery("(max-width: 48em)") === true;
	const groupCallsSupported = GroupCallManager.isSupported();
	// Fail closed: until /api/config confirms an SFU, the group-call button
	// stays disabled. A failed config request must not promise a call the
	// server cannot serve.
	const groupCallsEnabled = s.config?.livekitEnabled === true;
	const mobileChatOpen =
		isMobile &&
		(s.activeChat !== undefined ||
			s.pendingChatWith !== null ||
			s.activeThread !== null);
	const {
		messageSearchOpen,
		setMessageSearchOpen,
		scrollTarget,
		setScrollTarget,
		scrollNonceRef,
		chatToDelete,
		setChatToDelete,
		deletingChat,
		groupCallMinimized,
		setGroupCallMinimized,
		callMinimized,
		setCallMinimized,
		switchTarget,
		setSwitchTarget,
		requestGroupJoin,
		requestDirectCall,
		confirmSwitch,
		confirmDeleteChat,
		openChat,
		selectChannelResult,
		closeMobileChat,
	} = useChatPageState(s);
	if (s.activeAccount === null || s.user === null) {
		return null;
	}

	return (
		<ChatContext.Provider value={s}>
			<Stack
				h="var(--app-height, 100dvh)"
				gap={0}
				style={{ minHeight: 0, overflow: "hidden" }}
			>
				<MultiDeviceKeyModal
					activeToken={s.activeAccount?.token ?? null}
					activeScope={s.user.id}
				/>
				<MessageSearchModal
					open={messageSearchOpen}
					onClose={() => setMessageSearchOpen(false)}
					userId={s.user.id}
					chats={s.chats}
					onSelect={(chatId, messageId) => {
						openChat(chatId);
						scrollNonceRef.current += 1;
						setScrollTarget({
							messageId,
							nonce: scrollNonceRef.current,
						});
					}}
				/>
				<AccountSwitcher
					open={s.switcherOpen}
					onClose={() => s.setSwitcherOpen(false)}
					onLogout={s.logout}
				/>
				<RecoveryModal activeToken={s.activeAccount?.token ?? null} />
				<BackupSetupGate activeToken={s.activeAccount?.token ?? null} />
				<AppHeader
					accountKey={s.user.id}
					onSwitcherToggle={() => s.setSwitcherOpen(true)}
					onOpenMessageSearch={() => setMessageSearchOpen(true)}
				/>
				<AudioPlayerBar />
				<div
					style={{
						display: "flex",
						flex: 1,
						minHeight: 0,
						overflow: "hidden",
					}}
				>
					{(!isMobile || !mobileChatOpen) && (
						<ErrorBoundary>
							<ChatSidebar
								s={s}
								userId={s.user.id}
								fullWidth={isMobile}
								onDeleteChat={setChatToDelete}
								onSelectChat={openChat}
								onSelectChannel={selectChannelResult}
							/>
						</ErrorBoundary>
					)}
					{(!isMobile || mobileChatOpen) && (
						<Paper
							component="main"
							style={{
								flex: 1,
								minHeight: 0,
								overflow: "hidden",
								borderRadius: 0,
								background: "var(--mantine-color-dark-9)",
							}}
						>
							{s.activeThread === null ? (
								<Stack
									h="100%"
									gap={0}
									style={{ minHeight: 0, overflow: "hidden" }}
								>
									{s.pendingChatWith === null ? (
										s.activeChat === undefined ? (
											<Center style={{ flex: 1 }}>
												<Text ta="center" c="dimmed" size="sm">
													{t("chat.selectPrompt")}
												</Text>
											</Center>
										) : (
											<ActiveChatView
												s={s}
												userId={s.user.id}
												groupCallMinimized={groupCallMinimized}
												onRestoreGroupCall={() => setGroupCallMinimized(false)}
												groupCallsSupported={groupCallsSupported}
												groupCallsEnabled={groupCallsEnabled}
												onRequestGroupJoin={requestGroupJoin}
												onRequestDirectCall={requestDirectCall}
												scrollToMessageId={scrollTargetId(scrollTarget)}
												scrollToMessageNonce={scrollTargetNonce(scrollTarget)}
												onBack={isMobile ? closeMobileChat : undefined}
											/>
										)
									) : (
										<PendingChatView
											s={s}
											userId={s.user.id}
											onBack={isMobile ? closeMobileChat : undefined}
										/>
									)}
								</Stack>
							) : (
								<ThreadView />
							)}
						</Paper>
					)}
				</div>
				<CallOverlays
					s={s}
					groupCallsSupported={groupCallsSupported}
					isMobile={isMobile}
					groupCallMinimized={groupCallMinimized}
					onMinimizeGroupCall={() => setGroupCallMinimized(true)}
					onRestoreGroupCall={() => setGroupCallMinimized(false)}
					onLeaveGroupCall={() => {
						setGroupCallMinimized(false);
						void s.groupCall?.leave();
					}}
					callMinimized={callMinimized}
					onMinimizeCall={() => setCallMinimized(true)}
					onRestoreCall={() => setCallMinimized(false)}
				/>
				<Modal
					opened={switchTarget !== null}
					onClose={() => setSwitchTarget(null)}
					title={t("call.switchTitle")}
					centered
				>
					<Stack>
						<Text size="sm">
							{switchTarget?.kind === "direct"
								? t("call.switchToDirectConfirm")
								: t("call.switchConfirm")}
						</Text>
						<Group justify="flex-end">
							<Button variant="default" onClick={() => setSwitchTarget(null)}>
								{t("call.cancel")}
							</Button>
							<Button color="red" onClick={() => void confirmSwitch()}>
								{switchTarget?.kind === "direct"
									? t("call.switchToDirectAction")
									: t("call.switchConfirmAction")}
							</Button>
						</Group>
					</Stack>
				</Modal>
				<Modal
					opened={chatToDelete !== null}
					onClose={() => {
						if (!deletingChat) setChatToDelete(null);
					}}
					title={t("chat.deleteChatTitle")}
				>
					<Stack gap="md">
						<Text size="sm">
							{t("chat.deleteChatConfirm", {
								title:
									chatToDelete === null
										? ""
										: chatTitle(chatToDelete, s.user.id),
							})}
						</Text>
						<Group justify="flex-end" gap="xs">
							<Button
								variant="default"
								disabled={deletingChat}
								onClick={() => setChatToDelete(null)}
							>
								{t("accounts.cancel")}
							</Button>
							<Button
								color="red"
								loading={deletingChat}
								onClick={() => {
									void confirmDeleteChat();
								}}
							>
								{t("chat.deleteChat")}
							</Button>
						</Group>
					</Stack>
				</Modal>
				<CreateChannelModal
					open={s.createChannelOpen}
					onClose={() => s.setCreateChannelOpen(false)}
					onCreate={s.handleCreateChannel}
				/>
				<CreateGroupModal
					open={s.createGroupOpen}
					onClose={() => s.setCreateGroupOpen(false)}
					onCreate={s.handleCreateGroup}
				/>
				<GroupSettingsModal
					open={
						s.groupSettingsChatId !== null &&
						s.groupSettings?.type !== "channel"
					}
					chat={s.groupSettings}
					onClose={s.closeGroupSettings}
					onRename={s.handleRenameGroup}
					onAddMember={s.handleAddGroupMember}
					onRemoveMember={s.handleRemoveGroupMember}
					onDelete={s.handleDeleteGroup}
					onUploadAvatar={s.handleUploadGroupAvatar}
				/>
				<ChannelSettingsModal
					open={
						s.groupSettingsChatId !== null &&
						s.groupSettings?.type === "channel"
					}
					chat={s.groupSettings}
					onClose={s.closeGroupSettings}
					onRefresh={() => {
						const chatId = s.groupSettingsChatId;
						if (chatId !== null) void s.openGroupSettings(chatId);
					}}
					onUploadAvatar={s.handleUploadGroupAvatar}
					onAddMember={s.handleAddGroupMember}
					onRemoveMember={s.handleRemoveGroupMember}
					onDelete={s.handleDeleteGroup}
				/>
				<LocationPickerModal
					open={s.locationPickerOpen}
					initial={s.pendingLocation}
					onClose={() => s.setLocationPickerOpen(false)}
					onConfirm={s.handleLocationConfirm}
				/>
			</Stack>
		</ChatContext.Provider>
	);
}
