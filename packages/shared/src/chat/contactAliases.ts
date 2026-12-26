import {
	deleteContactAlias as apiDeleteContactAlias,
	listContactAliases as apiListContactAliases,
	setContactAlias as apiSetContactAlias,
} from "../api/misc.ts";
import { openContactAlias, sealContactAlias } from "../e2ee/aliasCrypto.ts";
import { getMyKeyPair } from "../e2ee/identity.ts";
import {
	type ContactAliasCache,
	contactAliasCacheFromList,
	readContactAliasCache,
	storeContactAliasCache,
} from "../sync/contactAliasCache.ts";

export function decryptContactAliasCache(
	cache: ContactAliasCache,
): Promise<Record<string, string>> {
	return decryptContactAliasCacheFor(cache);
}

export async function decryptContactAliasCacheFor(
	cache: ContactAliasCache,
	scope?: string,
): Promise<Record<string, string>> {
	const keyPair = await getMyKeyPair(scope);
	if (keyPair === null) return {};
	const out: Record<string, string> = {};
	for (const [contactId, entry] of Object.entries(cache)) {
		const alias = await openContactAlias(entry.ciphertext, keyPair);
		if (alias !== null && alias !== "") out[contactId] = alias;
	}
	return out;
}

// readCachedContactAliasesFor decrypts the cache of a specific account. The
// service worker uses it while handling a push for the background session,
// when no account is active in the window context.
export async function readCachedContactAliasesFor(
	scope: string,
): Promise<Record<string, string>> {
	return decryptContactAliasCacheFor(await readContactAliasCache(scope), scope);
}

export async function readCachedContactAliases(): Promise<
	Record<string, string>
> {
	return decryptContactAliasCache(await readContactAliasCache());
}

export async function loadContactAliases(
	token: string,
): Promise<Record<string, string>> {
	const { aliases } = await apiListContactAliases(token);
	await storeContactAliasCache(contactAliasCacheFromList(aliases));
	return decryptContactAliasCache(contactAliasCacheFromList(aliases));
}

export async function saveContactAlias(
	token: string,
	contactId: string,
	alias: string,
): Promise<Record<string, string>> {
	const trimmed = alias.trim();
	const current = await readContactAliasCache();
	if (trimmed === "") {
		await apiDeleteContactAlias(token, contactId);
		delete current[contactId];
		await storeContactAliasCache(current);
		return decryptContactAliasCache(current);
	}
	const keyPair = await getMyKeyPair();
	if (keyPair === null) throw new Error("account encryption key is locked");
	const ciphertext = await sealContactAlias(trimmed, keyPair);
	await apiSetContactAlias(token, contactId, ciphertext);
	current[contactId] = { ciphertext, updatedAt: new Date().toISOString() };
	await storeContactAliasCache(current);
	return decryptContactAliasCache(current);
}
