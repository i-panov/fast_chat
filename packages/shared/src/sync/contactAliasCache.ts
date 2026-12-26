import { getActiveAccountKey, metaRepo } from "../storage.ts";
import type { ContactAlias } from "../types/api.ts";

const ALIASES_META = "contactAliases";

export interface ContactAliasCacheEntry {
	ciphertext: string;
	updatedAt: string;
}

export type ContactAliasCache = Record<string, ContactAliasCacheEntry>;

export function contactAliasCacheFromList(
	aliases: ContactAlias[],
): ContactAliasCache {
	const cache: ContactAliasCache = {};
	for (const alias of aliases) {
		cache[alias.contactId] = {
			ciphertext: alias.ciphertext,
			updatedAt: alias.updatedAt,
		};
	}
	return cache;
}

export async function readContactAliasCache(
	scope?: string,
): Promise<ContactAliasCache> {
	const raw =
		scope === undefined
			? await metaRepo.get(ALIASES_META)
			: await metaRepo.getFor(scope, ALIASES_META);
	if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return {};
	const out: ContactAliasCache = {};
	for (const [contactId, value] of Object.entries(
		raw as Record<string, unknown>,
	)) {
		if (value === null || typeof value !== "object") continue;
		const entry = value as { ciphertext?: unknown; updatedAt?: unknown };
		if (typeof entry.ciphertext === "string") {
			out[contactId] = {
				ciphertext: entry.ciphertext,
				updatedAt: typeof entry.updatedAt === "string" ? entry.updatedAt : "",
			};
		}
	}
	return out;
}

export async function storeContactAliasCache(
	cache: ContactAliasCache,
	scope?: string,
): Promise<void> {
	if (scope !== undefined && scope !== getActiveAccountKey()) {
		await metaRepo.setNoNotifyFor(scope, ALIASES_META, cache);
		return;
	}
	await metaRepo.set(ALIASES_META, cache);
}

export async function replaceContactAliasCache(
	aliases: ContactAlias[],
): Promise<void> {
	await storeContactAliasCache(contactAliasCacheFromList(aliases));
}
