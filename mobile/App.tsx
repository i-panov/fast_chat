import type { Chat } from "@fastchat/shared/types/api";
import { chatTitle } from "@fastchat/shared/utils/chat";
import { stripMeta } from "@fastchat/shared/utils/helpers";
import { useEffect, useState } from "react";
import { Linking, StatusBar, StyleSheet, Text, View } from "react-native";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import { useMobileLocalLock } from "./src/app/hooks/useMobileLocalLock.ts";
import { chatIdFromUrl } from "./src/app/links.ts";
import type {
	MobileSessionController,
	MobileSessionSnapshot,
} from "./src/app/MobileSession.ts";
import { useInviteLink } from "./src/app/useInviteLink.ts";
import { useMobileClient } from "./src/app/useMobileClient.ts";
import { loadLocalePreference } from "./src/i18n/persistence.ts";
import { useI18n } from "./src/i18n/store.ts";
import { expoSecureValueStore } from "./src/platform/expoSecureStore.ts";
import { subscribeNotificationTaps } from "./src/platform/localNotifications.ts";
import {
	getMobilePlatform,
	type MobilePlatform,
	resetMobilePlatformForTests,
} from "./src/platform/runtime.ts";
import { loadServerAddress } from "./src/platform/serverAddress.ts";
import { AdminScreen } from "./src/screens/admin/AdminScreen.tsx";
import { ChatScreen } from "./src/screens/chat/ChatScreen.tsx";
import { ChatListScreen } from "./src/screens/chats/ChatListScreen.tsx";
import { NewChatScreen } from "./src/screens/chats/NewChatScreen.tsx";
import { SearchScreen } from "./src/screens/chats/SearchScreen.tsx";
import { InviteJoinScreen } from "./src/screens/InviteJoinScreen.tsx";
import { LockScreen } from "./src/screens/LockScreen.tsx";
import { LoginScreen } from "./src/screens/LoginScreen.tsx";
import { ServerAddressScreen } from "./src/screens/ServerAddressScreen.tsx";
import { BlockedUsersScreen } from "./src/screens/settings/BlockedUsersScreen.tsx";
import { ProfileScreen } from "./src/screens/settings/ProfileScreen.tsx";
import { RecoveryScreen } from "./src/screens/settings/RecoveryScreen.tsx";
import { SecurityScreen } from "./src/screens/settings/SecurityScreen.tsx";
import { SessionsScreen } from "./src/screens/settings/SessionsScreen.tsx";

type BootState =
	| { kind: "loading" }
	| { kind: "needs-server" }
	| { kind: "ready"; platform: MobilePlatform }
	| { kind: "error"; message: string };

const NEEDS_SERVER: BootState = { kind: "needs-server" };

type ProfilePanel = "profile" | "security" | "sessions" | "admin" | "blocked";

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
	onChangeServer,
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
	onChangeServer?: () => void;
}) {
	if (panel === "security") {
		return <SecurityScreen token={token} onBack={() => onPanel(null)} />;
	}
	if (panel === "sessions") {
		return (
			<SessionsScreen
				session={session}
				token={token}
				onBack={() => onPanel(null)}
			/>
		);
	}
	if (panel === "admin") {
		return <AdminScreen token={token} onBack={() => onPanel(null)} />;
	}
	if (panel === "blocked") {
		return (
			<BlockedUsersScreen
				token={token}
				userId={userId}
				onBack={() => onPanel(null)}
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
			onSecurity={() => onPanel("security")}
			onSessions={() => onPanel("sessions")}
			onBlocked={() => onPanel("blocked")}
			onAdmin={isAdmin ? () => onPanel("admin") : undefined}
			onChangeServer={onChangeServer}
		/>
	);
}

function MobileApp({
	platform,
	onChangeServer,
}: {
	platform: MobilePlatform;
	onChangeServer?: () => void;
}) {
	const { session, snapshot, syncState, typingUsers, handleTyping } =
		useMobileClient(platform);
	const [activeChat, setActiveChat] = useState<Chat | null>(null);
	const [searchOpen, setSearchOpen] = useState(false);
	const [newChatOpen, setNewChatOpen] = useState(false);
	const [panel, setPanel] = useState<ProfilePanel | null>(null);
	const [addAccountOpen, setAddAccountOpen] = useState(false);
	const [recoveryOpen, setRecoveryOpen] = useState(false);
	const activeAccount = snapshot.activeAccount;
	const localLock = useMobileLocalLock(activeAccount?.token ?? null);
	const { inviteToken, setInviteToken } = useInviteLink(activeAccount !== null);

	const activeUserId = activeAccount?.user.id;
	const accountKey = activeUserId ?? null;

	useEffect(() => {
		if (activeAccount === null) return;
		let alive = true;
		const openChatById = (chatId: string) => {
			void platform.storage.chats.getById(chatId).then((stored) => {
				if (!alive || stored === undefined) return;
				setSearchOpen(false);
				setNewChatOpen(false);
				setPanel(null);
				setAddAccountOpen(false);
				setRecoveryOpen(false);
				setInviteToken(null);
				setActiveChat(stripMeta(stored));
			});
		};
		const unsubscribeTaps = subscribeNotificationTaps((target) => {
			if (target.kind === "chat") openChatById(target.chatId);
			if (target.kind === "invite") setInviteToken(target.token);
		});
		const handleUrl = (url: string | null | undefined) => {
			if (!alive || url === null || url === undefined) return;
			const chatId = chatIdFromUrl(url);
			if (chatId !== null) openChatById(chatId);
		};
		void Linking.getInitialURL()
			.then(handleUrl)
			.catch(() => undefined);
		const subscription = Linking.addEventListener("url", (event) => {
			handleUrl(event.url);
		});
		return () => {
			alive = false;
			unsubscribeTaps();
			subscription.remove();
		};
	}, [activeAccount, platform, setInviteToken]);
	const [lastAccountKey, setLastAccountKey] = useState<string | null>(
		accountKey,
	);
	if (lastAccountKey !== accountKey) {
		setLastAccountKey(accountKey);
		setActiveChat(null);
		setSearchOpen(false);
		setNewChatOpen(false);
		setPanel(null);
		setAddAccountOpen(false);
		setRecoveryOpen(false);
		setInviteToken(null);
	}

	if (activeAccount === null) {
		return (
			<LoginScreen
				session={session}
				onAccount={(params) => session.addAccount(params)}
			/>
		);
	}

	if (addAccountOpen) {
		return (
			<LoginScreen
				session={session}
				onAccount={(params) => {
					session.addAccount(params);
					setAddAccountOpen(false);
				}}
				onBack={() => setAddAccountOpen(false)}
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

	if (panel !== null) {
		return (
			<ProfilePanelView
				panel={panel}
				platform={platform}
				session={session}
				snapshot={snapshot}
				token={activeAccount.token}
				userId={activeAccount.user.id}
				isAdmin={activeAccount.user.isAdmin === true}
				onAddAccount={() => setAddAccountOpen(true)}
				onPanel={setPanel}
				onChangeServer={onChangeServer}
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
					void platform.storage.chats.getById(chatId).then((stored) => {
						if (stored !== undefined) {
							setActiveChat(stripMeta(stored));
						}
					});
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
				onOpenChat={(chatId) => {
					void platform.storage.chats.getById(chatId).then((stored) => {
						if (stored !== undefined) {
							setActiveChat(stripMeta(stored));
							setSearchOpen(false);
						}
					});
				}}
			/>
		);
	}

	if (activeChat !== null) {
		return (
			<ChatScreen
				platform={platform}
				chat={activeChat}
				title={chatTitle(activeChat, activeAccount.user.id)}
				token={activeAccount.token}
				userId={activeAccount.user.id}
				userNick={activeAccount.user.nick}
				onBack={() => setActiveChat(null)}
				onChatUpdated={setActiveChat}
				typingUsers={typingUsers}
				onTyping={handleTyping}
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
			onOpenChat={setActiveChat}
			onSearch={() => setSearchOpen(true)}
			onNewChat={() => setNewChatOpen(true)}
			onProfile={() => setPanel("profile")}
			onLogout={() => session.logout()}
		/>
	);
}

export default function App() {
	const { t } = useI18n();
	const [state, setState] = useState<BootState>({ kind: "loading" });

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

	function handleChangeServer(): void {
		resetMobilePlatformForTests();
		setState(NEEDS_SERVER);
	}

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
			<SafeAreaView style={styles.root}>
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
					<MobileApp
						platform={state.platform}
						onChangeServer={handleChangeServer}
					/>
				) : null}
			</SafeAreaView>
		</SafeAreaProvider>
	);
}

const styles = StyleSheet.create({
	root: { flex: 1, backgroundColor: "#0f1115" },
	center: { flex: 1, justifyContent: "center", padding: 24, gap: 10 },
	title: { color: "#f4f6fb", fontSize: 28, fontWeight: "700" },
	detail: { color: "#d6dce8", fontSize: 14 },
	error: { color: "#ff8a8a", fontSize: 14 },
});
