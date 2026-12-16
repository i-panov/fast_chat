export const SESSION_ACCOUNTS_KEY = "accounts";
export const SESSION_ACTIVE_TOKEN_KEY = "activeToken";

export interface StoredUser {
	id: string;
	nick: string;
	avatarUrl?: string;
	// Mirrors the public profile of the account. Older stored accounts
	// predate the field, so it is optional and read as false.
	isAdmin?: boolean;
	isBot?: boolean;
}

export interface StoredAccount {
	token: string;
	user: StoredUser;
	email: string;
	expiresAt: string;
	sessionId?: string;
	deviceId?: string;
	deviceName?: string;
}
