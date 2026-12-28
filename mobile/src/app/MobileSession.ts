import {
	completeRegistration,
	revokeSession,
	sendCode,
	verifyCode,
} from "@fastchat/shared/api";
import { configureApi } from "@fastchat/shared/api/runtime";
import { clearLocalKeys, lockLocalKeys } from "@fastchat/shared/e2ee/keys";
import type { StoredUserPatch } from "@fastchat/shared/session/actions";
import {
	readAccounts,
	resolveActiveToken,
} from "@fastchat/shared/session/activeToken";
import {
	addAccountSession,
	handleUnauthorizedSession,
	logoutAllSession,
	logoutSession,
	removeAccountSession,
	sessionExpiredSession,
	switchAccountSession,
	updateAccountUserSession,
} from "@fastchat/shared/session/controller";
import { refreshAccountTokenStorage } from "@fastchat/shared/session/mutations";
import type { StoredAccount, StoredUser } from "@fastchat/shared/types/session";
import type { MobilePlatform } from "../platform/runtime.ts";

export interface MobileSessionSnapshot {
	accounts: StoredAccount[];
	activeAccount: StoredAccount | null;
	activeToken: string | null;
}

export interface AddMobileAccountParams {
	token: string;
	user: StoredUser;
	email: string;
	expiresAt: string;
	sessionId?: string;
	deviceId?: string;
	deviceName?: string;
}

export interface LoginHandlers {
	onRegistered: (params: AddMobileAccountParams) => void;
}

export class MobileSessionController {
	private readonly platform: MobilePlatform;
	private accounts: StoredAccount[];
	private activeToken: string | null;
	private snapshot: MobileSessionSnapshot;
	private readonly listeners = new Set<() => void>();

	constructor(platform: MobilePlatform) {
		this.platform = platform;
		this.accounts = readAccounts();
		this.activeToken = resolveActiveToken(this.accounts);
		this.snapshot = this.buildSnapshot();
		this.syncActiveStorageKey();
		configureApi({
			onUnauthorized: (token) => {
				this.handleUnauthorized(token);
			},
		});
	}

	readonly subscribe = (listener: () => void): (() => void) => {
		this.listeners.add(listener);
		return () => {
			this.listeners.delete(listener);
		};
	};

	readonly getSnapshot = (): MobileSessionSnapshot => this.snapshot;

	private buildSnapshot(): MobileSessionSnapshot {
		const activeAccount =
			this.activeToken === null
				? null
				: (this.accounts.find(
						(account) => account.token === this.activeToken,
					) ?? null);
		return {
			accounts: this.accounts,
			activeAccount,
			activeToken: this.activeToken,
		};
	}

	private syncActiveStorageKey(): void {
		this.platform.storage.setActiveAccountKey(
			this.snapshot.activeAccount?.user.id ?? null,
		);
	}

	private emit(): void {
		this.snapshot = this.buildSnapshot();
		this.syncActiveStorageKey();
		for (const listener of this.listeners) listener();
	}

	private effects() {
		return {
			setAccounts: (accounts: StoredAccount[]) => {
				this.accounts = accounts;
				this.emit();
			},
			setActiveToken: (token: string | null) => {
				this.activeToken = token;
				this.emit();
			},
			lockLocalKeys: (userId: string) => lockLocalKeys(userId),
			clearAccountSwitchState: () => {},
			clearLocalKeysForAccount: (userId: string) => clearLocalKeys(userId),
			deleteAccountDB: (userId: string) => {
				void this.platform.storage
					.deleteAccountDatabase(userId)
					.catch(() => undefined);
			},
			navigateToLogin: () => {
				this.activeToken = null;
				this.emit();
			},
		};
	}

	addAccount(params: AddMobileAccountParams): void {
		addAccountSession(params, this.snapshot.activeAccount, this.effects());
	}

	switchAccount(token: string): void {
		switchAccountSession(
			token,
			this.snapshot.activeToken,
			this.accounts,
			this.effects(),
		);
	}

	private async forgetAccount(account: StoredAccount): Promise<void> {
		await clearLocalKeys(account.user.id).catch(() => undefined);
		await this.platform.storage
			.deleteAccountDatabase(account.user.id)
			.catch(() => undefined);
	}

	removeAccount(token: string): void {
		const account = this.accounts.find((item) => item.token === token);
		removeAccountSession(token, this.snapshot.activeToken, this.effects());
		if (account !== undefined) {
			void this.forgetAccount(account);
		}
	}

	async clearAllData(): Promise<void> {
		const accounts = [...this.accounts];
		for (const account of accounts) {
			removeAccountSession(
				account.token,
				this.snapshot.activeToken,
				this.effects(),
			);
		}
		await Promise.all(accounts.map((account) => this.forgetAccount(account)));
		await this.platform.fileCache
			.clearDecryptedFileCache(null)
			.catch(() => undefined);
		this.activeToken = null;
		this.emit();
	}

	updateAccountUser(user: StoredUserPatch): void {
		updateAccountUserSession(user, this.effects());
	}

	logout(): void {
		logoutSession(
			this.snapshot.activeToken,
			this.accounts,
			this.effects(),
			(token) => {
				void revokeSession(token);
			},
		);
	}

	async logoutAll(): Promise<void> {
		await logoutAllSession(
			this.snapshot.activeToken,
			this.accounts,
			this.effects(),
			(token) => revokeSession(token),
		);
	}

	sessionExpired(): void {
		sessionExpiredSession(
			this.snapshot.activeToken,
			this.accounts,
			this.effects(),
		);
	}

	handleUnauthorized(token: string): void {
		handleUnauthorizedSession(token, this.snapshot.activeToken, {
			...this.effects(),
			replacementFor: () => undefined,
		});
	}

	async refreshAccountToken(
		userId: string,
		oldToken: string,
	): Promise<{ token: string; expiresAt: string }> {
		return refreshAccountTokenStorage(userId, oldToken, (update, newToken) => {
			this.accounts = update.accounts;
			if (update.activeSwitched) this.activeToken = newToken;
			this.emit();
		});
	}

	async loginRequest(email: string): Promise<{ debugCode?: string }> {
		return sendCode(email.trim().toLowerCase());
	}

	async verifyLogin(
		email: string,
		code: string,
		device: { deviceId: string; deviceName: string },
	): Promise<Awaited<ReturnType<typeof verifyCode>>> {
		return verifyCode(email.trim().toLowerCase(), code.trim(), device);
	}

	async completeLogin(
		setupToken: string,
		nick: string,
		displayName: string,
		device: { deviceId: string; deviceName: string },
	): Promise<Awaited<ReturnType<typeof completeRegistration>>> {
		return completeRegistration(
			setupToken,
			nick.trim().toLowerCase(),
			device,
			displayName.trim() || nick.trim().toLowerCase(),
		);
	}
}
