/* eslint-disable max-lines -- top-level mobile router owns screens, call overlays and key lifecycle modals. */
import { onLocalLockRemoved } from "@fastchat/shared/e2ee/keys";
import { type ReactNode, useEffect, useState } from "react";
import { Alert, StatusBar, StyleSheet, Text, View } from "react-native";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import {
	noteMobileUserActivity,
	useMobileLocalLock,
} from "./src/app/hooks/useMobileLocalLock.ts";
import type {
	MobileSessionController,
	MobileSessionSnapshot,
} from "./src/app/MobileSession.ts";
import { installSystemBackHandler } from "./src/app/navigation/useSystemBack.ts";
import { BackupSetupGate } from "./src/app/settings/BackupSetupGate.tsx";
import { RecipientKeyChangeModal } from "./src/app/settings/RecipientKeyChangeModal.tsx";
import { useKeyRecovery } from "./src/app/useKeyRecovery.ts";
import { useMobileClient } from "./src/app/useMobileClient.ts";
import { useNotificationDeepLinks } from "./src/app/useNotificationDeepLinks.ts";
import {
	AudioPlaybackBar,
	AudioPlayerProvider,
	useResetAudioOnKey,
} from "./src/components/AudioPlayerProvider.tsx";
import { ErrorBoundary } from "./src/components/ErrorBoundary.tsx";
import { loadLocalePreference } from "./src/i18n/persistence.ts";
import { useI18n } from "./src/i18n/store.ts";
import { expoSecureValueStore } from "./src/platform/expoSecureStore.ts";
import {
	getMobilePlatform,
	type MobilePlatform,
	resetMobilePlatformForTests,
} from "./src/platform/runtime.ts";
import { loadServerAddress } from "./src/platform/serverAddress.ts";
import { AdminScreen } from "./src/screens/admin/AdminScreen.tsx";
import { activeCallScreen } from "./src/screens/call/activeCallScreen.tsx";
import { CallBar } from "./src/screens/call/CallBar.tsx";
import { GroupCallBanner } from "./src/screens/call/GroupCallBanner.tsx";
import { GroupCallScreen } from "./src/screens/call/GroupCallScreen.tsx";
import {
	openStoredChat,
	type ProfilePanel,
	useMobileNavigation,
} from "./src/screens/chat/parts/hooks/useMobileNavigation.ts";
import { MobileChatScreen } from "./src/screens/chat/parts/MobileChatScreen.tsx";
import { ChatListScreen } from "./src/screens/chats/ChatListScreen.tsx";
import { NewChatScreen } from "./src/screens/chats/NewChatScreen.tsx";
import { SearchScreen } from "./src/screens/chats/SearchScreen.tsx";
import { InviteJoinScreen } from "./src/screens/InviteJoinScreen.tsx";
import { LockScreen } from "./src/screens/LockScreen.tsx";
import { LoginScreen } from "./src/screens/LoginScreen.tsx";
import { ServerAddressScreen } from "./src/screens/ServerAddressScreen.tsx";
import { BlockedUsersScreen } from "./src/screens/settings/BlockedUsersScreen.tsx";
import { KeySetupModal } from "./src/screens/settings/KeySetupModal.tsx";
import { NotificationsScreen } from "./src/screens/settings/profile/NotificationsScreen.tsx";
import { ProfileScreen } from "./src/screens/settings/profile/ProfileScreen.tsx";
import { RecoveryScreen } from "./src/screens/settings/RecoveryScreen.tsx";
import { SecurityScreen } from "./src/screens/settings/SecurityScreen.tsx";
import { SessionsScreen } from "./src/screens/settings/SessionsScreen.tsx";

type BootState =
	| { kind: "loading" }
	| { kind: "needs-server" }
	| { kind: "ready"; platform: MobilePlatform }
	| { kind: "error"; message: string };

const NEEDS_SERVER: BootState = { kind: "needs-server" };

function ProfilePanelView({
	panel,
	platform,
	session,
	snapshot,
	token,
	userId,
	isAdmin,
	onAddAccount,
	onPanel,
}: {
	panel: ProfilePanel;
	platform: MobilePlatform;
	session: MobileSessionController;
	snapshot: MobileSessionSnapshot;
	token: string;
	userId: string;
	isAdmin: boolean;
	onAddAccount: () => void;
	onPanel: (panel: ProfilePanel | null) => void;
}) {
	const backToProfile = () => onPanel("profile");
	if (panel === "notifications") {
		return <NotificationsScreen token={token} onBack={backToProfile} />;
	}
	if (panel === "security") {
		return <SecurityScreen token={token} onBack={backToProfile} />;
	}
	if (panel === "sessions") {
		return (
			<SessionsScreen session={session} token={token} onBack={backToProfile} />
		);
	}
	if (panel === "admin") {
		return <AdminScreen token={token} userId={userId} onBack={backToProfile} />;
	}
	if (panel === "blocked") {
		return (
			<BlockedUsersScreen
				token={token}
				userId={userId}
				onBack={backToProfile}
			/>
		);
	}
	return (
		<ProfileScreen
			platform={platform}
			session={session}
			snapshot={snapshot}
			onBack={() => onPanel(null)}
			onAddAccount={onAddAccount}
			onNotifications={() => onPanel("notifications")}
			onSecurity={() => onPanel("security")}
			onSessions={() => onPanel("sessions")}
			onBlocked={() => onPanel("blocked")}
			onAdmin={isAdmin ? () => onPanel("admin") : undefined}
			onLogout={() => {
				void session.logout();
			}}
		/>
	);
}

function KeyRecoveryGate({
	token,
	onDone,
}: {
	token: string;
	onDone: () => void;
}) {
	const { t } = useI18n();
	return (
		<RecoveryScreen
			token={token}
			onBack={onDone}
			onDone={onDone}
			backLabel={t("backup.recoveryLater")}
		/>
	);
}

function ProfilePanelGate(props: {
	panel: ProfilePanel;
	platform: MobilePlatform;
	session: MobileSessionController;
	snapshot: MobileSessionSnapshot;
	onAddAccount: () => void;
	onPanel: (panel: ProfilePanel | null) => void;
}) {
	const account = props.snapshot.activeAccount;
	if (account === null) return null;
	return (
		<ProfilePanelView
			panel={props.panel}
			platform={props.platform}
			session={props.session}
			snapshot={props.snapshot}
			token={account.token}
			userId={account.user.id}
			isAdmin={account.user.isAdmin === true}
			onAddAccount={props.onAddAccount}
			onPanel={props.onPanel}
		/>
	);
}

function useMobileNotificationLinks(
	enabled: boolean,
	call: ReturnType<typeof useMobileClient>["call"],
	onOpenChat: (chatId: string) => void,
	onInvite: (token: string) => void,
	setGroupJoinChatId: (chatId: string | null) => void,
): void {
	useNotificationDeepLinks({
		enabled,
		onOpenChat,
		onInvite,
		onCallAction: (action, callId, chatId) => {
			if (action === "join") {
				if (chatId !== null && chatId !== "") setGroupJoinChatId(chatId);
				return;
			}
			void call.handleAction(action, callId);
		},
	});
}

function useCallPresentationReset(
	phase: string,
	setCallMinimized: (value: boolean) => void,
	setIncomingSnoozedCallId: (value: string | null) => void,
): void {
	useEffect(() => {
		if (phase === "idle" || phase === "ended") {
			setCallMinimized(false);
			setIncomingSnoozedCallId(null);
		}
	}, [phase, setCallMinimized, setIncomingSnoozedCallId]);
}

// eslint-disable-next-line max-lines-per-function -- top-level mobile router owns all screen switches; splitting would duplicate navigation state.
function MobileApp({ platform }: { platform: MobilePlatform }) {
	const { t } = useI18n();
	const {
		session,
		snapshot,
		syncState,
		online,
		typingUsers,
		handleTyping,
		call,
		groupCall,
	} = useMobileClient(platform);
	const activeAccount = snapshot.activeAccount;
	const recovery = useKeyRecovery(activeAccount?.token);
	const localLock = useMobileLocalLock(activeAccount?.token ?? null);
	const [groupCallMinimized, setGroupCallMinimized] = useState(false);
	const groupCallId = groupCall.call?.id ?? null;
	useEffect(() => {
		void groupCallId;
		setGroupCallMinimized(false);
	}, [groupCallId]);
	useEffect(() => {
		if (groupCall.phase !== "active") setGroupCallMinimized(false);
	}, [groupCall.phase]);
	const {
		activeChat,
		setActiveChat,
		searchOpen,
		setSearchOpen,
		newChatOpen,
		setNewChatOpen,
		panel,
		setPanel,
		addAccountOpen,
		setAddAccountOpen,
		recoveryOpen,
		setRecoveryOpen,
		callMinimized,
		setCallMinimized,
		incomingSnoozedCallId,
		setIncomingSnoozedCallId,
		groupJoinChatId,
		setGroupJoinChatId,
		focusMessage,
		setFocusMessage,
		inviteToken,
		setInviteToken,
		openChatById,
	} = useMobileNavigation(platform, activeAccount);
	useMobileNotificationLinks(
		activeAccount !== null,
		call,
		openChatById,
		setInviteToken,
		setGroupJoinChatId,
	);
	useCallPresentationReset(
		call.state.phase,
		setCallMinimized,
		setIncomingSnoozedCallId,
	);
	const activeUserScope = activeAccount?.user.id ?? null;
	useResetAudioOnKey(
		activeUserScope === null
			? null
			: `${activeUserScope}:${localLock.enabled && localLock.locked ? "locked" : "active"}`,
	);
	useEffect(() => {
		if (activeUserScope === null) return;
		return onLocalLockRemoved((scope) => {
			if (scope === activeUserScope) {
				Alert.alert(t("Local PIN lock"), t("localLock.lockRemovedByRestore"));
			}
		});
	}, [activeUserScope, t]);

	const renderScreen = (): ReactNode => {
		if (activeAccount === null || addAccountOpen) {
			return (
				<LoginScreen
					session={session}
					onAccount={(params) => {
						session.addAccount(params);
						if (addAccountOpen) setAddAccountOpen(false);
					}}
					onBack={
						activeAccount !== null ? () => setAddAccountOpen(false) : undefined
					}
				/>
			);
		}

		if (recovery.recoveryNeeded && activeAccount !== null) {
			return (
				<KeyRecoveryGate
					token={activeAccount.token}
					onDone={recovery.markRecoveryHandled}
				/>
			);
		}

		if (localLock.enabled && localLock.locked) {
			if (recoveryOpen) {
				return (
					<RecoveryScreen
						token={activeAccount.token}
						onBack={() => setRecoveryOpen(false)}
						onDone={() => setRecoveryOpen(false)}
					/>
				);
			}
			return <LockScreen onForgot={() => setRecoveryOpen(true)} />;
		}

		const callScreen = activeCallScreen(
			call,
			activeChat,
			activeAccount.user.id,
			callMinimized,
			incomingSnoozedCallId,
			() => setCallMinimized(true),
			() => setIncomingSnoozedCallId(call.state.callId ?? null),
		);
		if (callScreen !== null) return callScreen;

		if (panel !== null) {
			return (
				<ProfilePanelGate
					panel={panel}
					platform={platform}
					session={session}
					snapshot={snapshot}
					onAddAccount={() => setAddAccountOpen(true)}
					onPanel={setPanel}
				/>
			);
		}

		if (newChatOpen) {
			return (
				<NewChatScreen
					platform={platform}
					token={activeAccount.token}
					userId={activeAccount.user.id}
					onBack={() => setNewChatOpen(false)}
					onOpenChat={(chat) => {
						setActiveChat(chat);
						setNewChatOpen(false);
					}}
				/>
			);
		}

		if (inviteToken !== null) {
			return (
				<InviteJoinScreen
					platform={platform}
					authToken={activeAccount.token}
					inviteToken={inviteToken}
					onCancel={() => setInviteToken(null)}
					onJoined={(chatId) => {
						setInviteToken(null);
						openStoredChat(platform, chatId, setActiveChat);
					}}
				/>
			);
		}

		if (searchOpen && activeAccount !== null) {
			return (
				<SearchScreen
					platform={platform}
					token={activeAccount.token}
					userId={activeAccount.user.id}
					onBack={() => setSearchOpen(false)}
					onOpenChat={(chatId, messageId) => {
						openStoredChat(platform, chatId, (chat) => {
							setActiveChat(chat);
							setSearchOpen(false);
							setFocusMessage(
								messageId !== undefined ? { chatId, messageId } : null,
							);
						});
					}}
				/>
			);
		}

		if (activeChat !== null) {
			return (
				<MobileChatScreen
					platform={platform}
					chat={activeChat}
					account={activeAccount}
					call={call}
					groupCall={groupCall}
					online={online}
					typingUsers={typingUsers}
					handleTyping={handleTyping}
					onBack={() => setActiveChat(null)}
					onChatUpdated={setActiveChat}
					onRestoreGroupCall={() => setGroupCallMinimized(false)}
					incomingSnoozed={
						call.state.phase === "incoming" &&
						incomingSnoozedCallId === call.state.callId
					}
					onRestoreIncoming={() => setIncomingSnoozedCallId(null)}
					groupJoinChatId={groupJoinChatId}
					onGroupJoinDone={() => setGroupJoinChatId(null)}
					focusMessage={focusMessage}
					onFocusConsumed={() => setFocusMessage(null)}
				/>
			);
		}

		return (
			<ChatListScreen
				platform={platform}
				session={session}
				userId={activeAccount.user.id}
				nick={activeAccount.user.nick}
				syncState={syncState}
				online={online}
				onOpenChat={setActiveChat}
				onSearch={() => setSearchOpen(true)}
				onNewChat={() => setNewChatOpen(true)}
				onProfile={() => setPanel("profile")}
				incomingCall={
					call.state.phase === "incoming" &&
					incomingSnoozedCallId === call.state.callId
						? call
						: undefined
				}
				onRestoreIncoming={() => setIncomingSnoozedCallId(null)}
			/>
		);
	};

	const overlaysAllowed =
		activeAccount !== null &&
		!recovery.recoveryNeeded &&
		!(localLock.enabled && localLock.locked);
	const groupCallFullscreen =
		groupCall.phase === "active" &&
		groupCall.call !== null &&
		!groupCallMinimized;
	const directCallMinimized =
		callMinimized &&
		(call.state.phase === "active" || call.state.phase === "outgoing");
	const groupCallBarVisible =
		!groupCallFullscreen &&
		groupCall.phase === "active" &&
		groupCall.call !== null &&
		groupCallMinimized;
	return (
		<View style={styles.screen}>
			<View style={styles.screenContent}>
				{groupCallFullscreen ? (
					<GroupCallScreen
						groupCall={groupCall}
						title={groupCall.callTitle || t("call.inProgress")}
						onMinimize={() => setGroupCallMinimized(true)}
					/>
				) : (
					renderScreen()
				)}
			</View>
			{groupCallBarVisible && groupCall.call !== null ? (
				<GroupCallBanner
					state={groupCall}
					activeCall={undefined}
					onRestore={() => {
						setGroupCallMinimized(false);
						if (activeChat?.id !== groupCall.call?.chatId) {
							openChatById(groupCall.call?.chatId ?? "");
						}
					}}
				/>
			) : null}
			{directCallMinimized && !groupCallFullscreen ? (
				<CallBar call={call} onRestore={() => setCallMinimized(false)} />
			) : null}
			{!groupCallFullscreen ? <AudioPlaybackBar /> : null}
			{overlaysAllowed ? (
				<>
					<KeySetupModal
						activeToken={activeAccount.token}
						activeScope={activeAccount.user.id}
					/>
					<RecipientKeyChangeModal
						activeToken={activeAccount.token}
						activeScope={activeAccount.user.id}
					/>
					<BackupSetupGate
						token={activeAccount.token}
						scope={activeAccount.user.id}
					/>
				</>
			) : null}
		</View>
	);
}

export default function App() {
	const { t } = useI18n();
	const [state, setState] = useState<BootState>({ kind: "loading" });
	const [shellRevision, setShellRevision] = useState(0);

	useEffect(() => installSystemBackHandler(), []);

	useEffect(() => {
		let cancelled = false;
		void (async () => {
			await loadLocalePreference(expoSecureValueStore).catch(() => undefined);
			const address = await loadServerAddress(expoSecureValueStore);
			if (cancelled) return;
			if (address === null) {
				setState(NEEDS_SERVER);
				return;
			}
			const platform = await getMobilePlatform();
			if (!cancelled) setState({ kind: "ready", platform });
		})().catch((error: unknown) => {
			if (cancelled) return;
			setState({
				kind: "error",
				message: error instanceof Error ? error.message : String(error),
			});
		});
		return () => {
			cancelled = true;
		};
	}, []);

	function handleServerSaved(): void {
		resetMobilePlatformForTests();
		setState({ kind: "loading" });
		void getMobilePlatform()
			.then((platform) => setState({ kind: "ready", platform }))
			.catch((error: unknown) => {
				setState({
					kind: "error",
					message: error instanceof Error ? error.message : String(error),
				});
			});
	}

	return (
		<SafeAreaProvider>
			<SafeAreaView style={styles.root} onTouchStart={noteMobileUserActivity}>
				<StatusBar barStyle="light-content" />
				{state.kind === "loading" ? (
					<View style={styles.center}>
						<Text style={styles.title}>Fast Chat</Text>
						<Text style={styles.detail}>{t("Starting native platform…")}</Text>
					</View>
				) : null}
				{state.kind === "error" ? (
					<View style={styles.center}>
						<Text style={styles.title}>Fast Chat</Text>
						<Text style={styles.error}>
							{t("Startup failed: {{message}}", { message: state.message })}
						</Text>
					</View>
				) : null}
				{state.kind === "needs-server" ? (
					<ServerAddressScreen
						store={expoSecureValueStore}
						onSaved={handleServerSaved}
					/>
				) : null}
				{state.kind === "ready" ? (
					<ErrorBoundary onReset={() => setShellRevision((value) => value + 1)}>
						<AudioPlayerProvider key={shellRevision}>
							<MobileApp platform={state.platform} />
						</AudioPlayerProvider>
					</ErrorBoundary>
				) : null}
			</SafeAreaView>
		</SafeAreaProvider>
	);
}

const styles = StyleSheet.create({
	root: { flex: 1, backgroundColor: "#0f1115" },
	screen: { flex: 1 },
	screenContent: { flex: 1 },
	center: { flex: 1, justifyContent: "center", padding: 24, gap: 10 },
	title: { color: "#f4f6fb", fontSize: 28, fontWeight: "700" },
	detail: { color: "#d6dce8", fontSize: 14 },
	error: { color: "#ff8a8a", fontSize: 14 },
});
