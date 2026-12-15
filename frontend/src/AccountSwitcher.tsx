/* eslint-disable max-lines -- the drawer, its submenu views and dialogs share one account surface. */
import {
	ActionIcon,
	Button,
	Drawer,
	Modal,
	Text,
	Title,
	UnstyledButton,
} from "@mantine/core";
import { useNavigate } from "@tanstack/react-router";
import { ArrowLeft, ChevronRight } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { clearAllData } from "./clearAllData.ts";
import { BackupSettingsModal } from "./components/chat/BackupSettingsModal.tsx";
import { BlockedUsersModal } from "./components/chat/BlockedUsersModal.tsx";
import { ProfileModal } from "./components/chat/ProfileModal.tsx";
import { SessionsModal } from "./components/chat/SessionsModal.tsx";
import { LanguageSelect } from "./components/LanguageSelect.tsx";
import { UserAvatar } from "./components/shared/UserAvatar.tsx";
import type { KeyPair } from "./e2ee/crypto.ts";
import { getMyKeyPair, hasServerKeyBackup } from "./e2ee/keys.ts";
import { useAuth } from "./hooks/useAuth.tsx";
import { refreshAppShell } from "./refreshAppShell.ts";
import { emitNotification } from "./utils/notify.ts";

const dividerBorder = "1px solid var(--mantine-color-dark-4)";
const hoverBackground = "var(--mantine-color-dark-6)";

// domainOf returns the server part of a user identifier ("nick:domain").
// Two accounts with the same nick on different servers must be tellable
// apart in the list.
function domainOf(userId: string): string {
	const index = userId.indexOf(":");

	return index === -1 ? "" : userId.slice(index + 1);
}

function ConfirmModal({
	open,
	title,
	body,
	confirmLabel,
	loading,
	onCancel,
	onConfirm,
}: {
	open: boolean;
	title: string;
	body: string;
	confirmLabel: string;
	loading?: boolean;
	onCancel: () => void;
	onConfirm: () => void;
}) {
	const { t } = useTranslation();
	return (
		<Modal opened={open} onClose={onCancel} title={title} size="sm">
			<Text size="sm" mb="md">
				{body}
			</Text>
			<div style={{ display: "flex", justifyContent: "flex-end", gap: "8px" }}>
				<Button variant="default" disabled={loading} onClick={onCancel}>
					{t("accounts.cancel")}
				</Button>
				<Button color="red" loading={loading} onClick={onConfirm}>
					{confirmLabel}
				</Button>
			</div>
		</Modal>
	);
}

interface Props {
	open: boolean;
	onClose: () => void;
	onLogout: () => void;
}

function AccountRow({
	account,
	isActive,
	onClick,
	showTopDivider,
}: {
	account: {
		token: string;
		user: { id: string; nick: string; avatarUrl?: string };
	};
	isActive: boolean;
	onClick: () => void;
	showTopDivider: boolean;
}) {
	const domain = domainOf(account.user.id);
	return (
		<UnstyledButton
			aria-current={isActive ? "true" : undefined}
			style={{
				display: "flex",
				alignItems: "center",
				gap: "12px",
				width: "100%",
				padding: "12px 16px",
				borderTop: showTopDivider ? dividerBorder : undefined,
				background: isActive ? hoverBackground : undefined,
			}}
			onMouseEnter={(e) => {
				e.currentTarget.style.background = hoverBackground;
			}}
			onMouseLeave={(e) => {
				if (!isActive) {
					e.currentTarget.style.background = "";
				}
			}}
			onClick={onClick}
		>
			<UserAvatar
				nick={account.user.nick}
				avatarUrl={account.user.avatarUrl}
				token={account.token}
				size={32}
			/>
			<div style={{ flex: 1, minWidth: 0 }}>
				<Text span style={{ fontSize: "14px", color: "white" }}>
					{account.user.nick}
				</Text>
				{domain !== "" && (
					<Text size="xs" c="dimmed" truncate>
						{domain}
					</Text>
				)}
			</div>
			{isActive && (
				<Text
					span
					style={{ color: "var(--mantine-color-blue-5)", fontSize: "14px" }}
				>
					✓
				</Text>
			)}
		</UnstyledButton>
	);
}

function AccountList({
	accounts,
	activeAccount,
	onSwitchAccount,
	onClose,
}: {
	accounts: {
		token: string;
		user: { id: string; nick: string; avatarUrl?: string };
	}[];
	activeAccount: {
		token: string;
		user: { id: string; nick: string; avatarUrl?: string };
	} | null;
	onSwitchAccount: (token: string) => void;
	onClose: () => void;
}) {
	return (
		<div
			data-testid="account-list"
			style={{
				flex: "1 1 auto",
				minHeight: 0,
				overflowY: "auto",
				overscrollBehavior: "contain",
			}}
		>
			{accounts.map((acc, index) => (
				<AccountRow
					key={acc.user.id}
					account={acc}
					isActive={acc.token === activeAccount?.token}
					showTopDivider={index > 0}
					onClick={() => {
						if (acc.token !== activeAccount?.token) {
							onSwitchAccount(acc.token);
							onClose();
						}
					}}
				/>
			))}
		</div>
	);
}

type AccountView = "root" | "security" | "settings" | "account";

function MenuRow({
	label,
	onClick,
	disabled = false,
	destructive = false,
	submenu = false,
	showTopDivider = false,
	title,
}: {
	label: string;
	onClick: () => void;
	disabled?: boolean;
	destructive?: boolean;
	submenu?: boolean;
	showTopDivider?: boolean;
	title?: string;
}) {
	return (
		<UnstyledButton
			disabled={disabled}
			title={title}
			onClick={onClick}
			style={{
				display: "flex",
				alignItems: "center",
				justifyContent: "space-between",
				gap: "8px",
				width: "100%",
				padding: "12px 16px",
				borderTop: showTopDivider ? dividerBorder : undefined,
				color: destructive
					? "var(--mantine-color-red-4)"
					: "var(--mantine-color-white)",
				opacity: disabled ? 0.5 : 1,
				cursor: disabled ? "not-allowed" : "pointer",
			}}
			onMouseEnter={(e) => {
				if (!disabled) {
					e.currentTarget.style.background = hoverBackground;
				}
			}}
			onMouseLeave={(e) => {
				e.currentTarget.style.background = "";
			}}
		>
			<Text size="sm" style={{ color: "inherit" }}>
				{label}
			</Text>
			{submenu && <ChevronRight size={16} aria-hidden />}
		</UnstyledButton>
	);
}

// The drawer has grouped submenus to keep the main account view short on
// mobile; each section opens inside the same drawer with a back button.
// eslint-disable-next-line max-lines-per-function
export function AccountSwitcher({ open, onClose, onLogout }: Props) {
	const { t } = useTranslation();
	const { accounts, activeAccount, switchAccount, logoutAll } = useAuth();
	const navigate = useNavigate();
	const [confirmLogout, setConfirmLogout] = useState(false);
	const [confirmClearData, setConfirmClearData] = useState(false);
	const [clearDataLoading, setClearDataLoading] = useState(false);
	const [backupOpen, setBackupOpen] = useState(false);
	const [backupExists, setBackupExists] = useState(false);
	const [sessionsOpen, setSessionsOpen] = useState(false);
	const [profileOpen, setProfileOpen] = useState(false);
	const [blocksOpen, setBlocksOpen] = useState(false);
	const [keyPair, setKeyPair] = useState<KeyPair | null>(null);
	const [view, setView] = useState<AccountView>("root");

	function closeDrawer() {
		setView("root");
		onClose();
	}

	useEffect(() => {
		if (!open || activeAccount === null) {
			setBackupExists(false);
			return;
		}
		let cancelled = false;
		void hasServerKeyBackup(activeAccount.token)
			.then((exists) => {
				if (!cancelled) setBackupExists(exists);
			})
			.catch(() => {
				if (!cancelled) setBackupExists(false);
			});
		return () => {
			cancelled = true;
		};
	}, [open, activeAccount]);

	useEffect(() => {
		if (!open) return;
		getMyKeyPair()
			.then(setKeyPair)
			.catch(() => setKeyPair(null));
	}, [open]);

	// Keep the key pair in sync after the backup modal mutates local keys.
	async function refreshKeyPair() {
		setKeyPair(await getMyKeyPair().catch(() => null));
	}

	async function handleClearData() {
		setClearDataLoading(true);
		let ok = false;
		try {
			const result = await clearAllData();
			ok = result.ok;
			if (!result.ok) {
				// A delete that is blocked by another tab reports success from
				// the platform; the account history (and its key) may still be
				// on disk, so the user must not be sent away believing it is
				// gone.
				console.error(
					"clearAllData left databases behind",
					result.remainingDatabases,
				);
			}
		} catch (err) {
			console.error("clearAllData failed", err);
		}
		if (!ok) {
			setClearDataLoading(false);
			setConfirmClearData(false);
			emitNotification(t("error.boundaryMessage"));
			return;
		}
		closeDrawer();
		window.location.replace("/login");
	}

	const sectionTitle: Record<Exclude<AccountView, "root">, string> = {
		security: t("accounts.sectionSecurity"),
		settings: t("accounts.sectionSettings"),
		account: t("accounts.sectionAccount"),
	};

	return (
		<Drawer
			opened={open}
			onClose={closeDrawer}
			size="280px"
			styles={{
				content: {
					display: "flex",
					flexDirection: "column",
					overflow: "hidden",
				},
				body: {
					flex: 1,
					minHeight: 0,
					display: "flex",
					flexDirection: "column",
					padding: 0,
				},
			}}
		>
			<div
				style={{
					padding: "16px",
					flexShrink: 0,
					borderBottom: dividerBorder,
					display: "flex",
					alignItems: "center",
					gap: "8px",
				}}
			>
				{view !== "root" && (
					<ActionIcon
						variant="subtle"
						color="gray"
						size="sm"
						aria-label={t("accounts.back")}
						onClick={() => setView("root")}
					>
						<ArrowLeft size={16} />
					</ActionIcon>
				)}
				<Title
					order={2}
					style={{ margin: 0, fontSize: "16px", color: "white" }}
				>
					{view === "root" ? t("accounts.title") : sectionTitle[view]}
				</Title>
			</div>
			{view === "root" ? (
				<>
					<AccountList
						accounts={accounts}
						activeAccount={activeAccount}
						onSwitchAccount={switchAccount}
						onClose={closeDrawer}
					/>
					<div
						data-testid="account-menu-root"
						style={{ borderTop: dividerBorder, flexShrink: 0 }}
					>
						<MenuRow
							label={t("profile.open")}
							onClick={() => setProfileOpen(true)}
							disabled={activeAccount === null}
						/>
						<MenuRow
							label={t("accounts.sectionSecurity")}
							onClick={() => setView("security")}
							submenu
							showTopDivider
						/>
						<MenuRow
							label={t("accounts.sectionSettings")}
							onClick={() => setView("settings")}
							submenu
							showTopDivider
						/>
						<MenuRow
							label={t("accounts.sectionAccount")}
							onClick={() => setView("account")}
							submenu
							showTopDivider
						/>
					</div>
				</>
			) : (
				<div
					data-testid={`account-menu-${view}`}
					style={{
						flex: "1 1 auto",
						minHeight: 0,
						overflowY: "auto",
						overscrollBehavior: "contain",
					}}
				>
					{view === "security" && (
						<>
							<MenuRow
								label={backupExists ? t("backup.manage") : t("backup.open")}
								onClick={() => setBackupOpen(true)}
								disabled={activeAccount === null}
							/>
							<MenuRow
								label={t("sessions.open")}
								onClick={() => setSessionsOpen(true)}
								disabled={activeAccount === null}
								showTopDivider
							/>
							<MenuRow
								label={t("blocks.open")}
								onClick={() => setBlocksOpen(true)}
								disabled={activeAccount === null}
								showTopDivider
							/>
						</>
					)}
					{view === "settings" && (
						<>
							<div style={{ padding: "16px" }}>
								<LanguageSelect />
							</div>
							<MenuRow
								label={t("accounts.refreshCache")}
								title={t("accounts.refreshCacheHint")}
								onClick={() => {
									void refreshAppShell();
								}}
								showTopDivider
							/>
							{activeAccount?.user.isAdmin === true && (
								<MenuRow
									label={t("admin.open")}
									onClick={() => {
										closeDrawer();
										void navigate({ to: "/admin" });
									}}
									showTopDivider
								/>
							)}
						</>
					)}
					{view === "account" && (
						<>
							<MenuRow
								label={t("accounts.add")}
								onClick={() => {
									closeDrawer();
									void navigate({ to: "/login", search: { add: "1" } });
								}}
							/>
							<MenuRow
								label={t("accounts.logout")}
								destructive
								onClick={() => setConfirmLogout(true)}
								showTopDivider
							/>
							<MenuRow
								label={t("accounts.clearData")}
								destructive
								onClick={() => setConfirmClearData(true)}
								showTopDivider
							/>
						</>
					)}
				</div>
			)}
			<ConfirmModal
				open={confirmLogout}
				title={t("accounts.logoutTitle")}
				body={t("accounts.logoutConfirm")}
				confirmLabel={t("accounts.logout")}
				onCancel={() => setConfirmLogout(false)}
				onConfirm={() => {
					setConfirmLogout(false);
					onLogout();
					closeDrawer();
				}}
			/>
			<ConfirmModal
				open={confirmClearData}
				title={t("accounts.clearDataTitle")}
				body={t("accounts.clearDataConfirm")}
				confirmLabel={t("accounts.clearData")}
				loading={clearDataLoading}
				onCancel={() => setConfirmClearData(false)}
				onConfirm={() => {
					void handleClearData();
				}}
			/>
			{activeAccount !== null && (
				<BlockedUsersModal
					open={blocksOpen}
					onClose={() => setBlocksOpen(false)}
					token={activeAccount.token}
				/>
			)}
			{activeAccount !== null && (
				<ProfileModal
					open={profileOpen}
					onClose={() => setProfileOpen(false)}
					token={activeAccount.token}
					user={activeAccount.user}
				/>
			)}
			{activeAccount !== null && (
				<SessionsModal
					open={sessionsOpen}
					onClose={() => setSessionsOpen(false)}
					token={activeAccount.token}
					onLogoutAll={logoutAll}
				/>
			)}
			{activeAccount !== null && (
				<BackupSettingsModal
					open={backupOpen}
					onClose={() => {
						setBackupOpen(false);
						void refreshKeyPair();
						if (activeAccount !== null) {
							void hasServerKeyBackup(activeAccount.token)
								.then(setBackupExists)
								.catch(() => setBackupExists(false));
						}
					}}
					token={activeAccount.token}
					keyPair={keyPair}
				/>
			)}
		</Drawer>
	);
}
