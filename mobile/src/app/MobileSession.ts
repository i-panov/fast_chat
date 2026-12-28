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
		await this.platform.fileCache
			.clearDecryptedFileCache(account.user.id)
			.catch(() => undefined);
	}

	removeAccount(token: string): void {
		const account = this.accounts.find((item) => item.token === token);
		removeAccountSession(token, this.snapshot.activeToken, this.effects());
		if (account !== undefined) {
			void this.forgetAccount(account);
		}
	}

	updateAccountUser(user: StoredUserPatch): void {
		updateAccountUserSession(user, this.effects());
	}

	async logout(): Promise<void> {
		const leaving = this.snapshot.activeAccount;
		const token = this.snapshot.activeToken;
		removeAccountSession(token ?? "", token, this.effects());
		if (token !== null) void revokeSession(token);
		if (leaving !== null) await this.forgetAccount(leaving);
		if (this.snapshot.activeToken === null) {
			this.platform.storage.setBackgroundSession(null);
		}
		await this.platform.authStorage.flush();
	}

	async logoutAll(): Promise<void> {
		const accounts = [...this.accounts];
		const tokens = accounts.map((account) => account.token);
		for (const account of accounts) {
			removeAccountSession(
				account.token,
				this.snapshot.activeToken,
				this.effects(),
			);
		}
		for (const token of tokens) void revokeSession(token);
		await Promise.all(accounts.map((account) => this.forgetAccount(account)));
		this.platform.storage.setBackgroundSession(null);
		await this.platform.authStorage.flush();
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
