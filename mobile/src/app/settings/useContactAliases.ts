import {
	loadContactAliases,
	readCachedContactAliases,
	saveContactAlias,
} from "@fastchat/shared/chat/contactAliases";
import type { ContactAliasMap } from "@fastchat/shared/utils/aliases";
import { useEffect, useState } from "react";
import {
	clearNativeContactAliases,
	syncNativeContactAliases,
} from "../../../modules/fastchat-unified-push/index.ts";

interface Snapshot {
	token: string;
	aliases: ContactAliasMap;
}

const EMPTY: Snapshot = { token: "", aliases: {} };
let snapshot: Snapshot = EMPTY;
let loadedToken = "";
const listeners = new Set<() => void>();

function publish(token: string, aliases: ContactAliasMap): void {
	snapshot = { token, aliases };
	void syncNativeContactAliases(aliases);
	for (const listener of listeners) listener();
}

async function loadToken(token: string): Promise<void> {
	if (loadedToken === token) return;
	loadedToken = token;
	try {
		const cached = await readCachedContactAliases();
		if (snapshot.token === token || Object.keys(cached).length > 0) {
			publish(token, cached);
		}
		const fresh = await loadContactAliases(token);
		publish(token, fresh);
	} catch (err) {
		console.warn("contact aliases load failed", err);
		loadedToken = "";
	}
}

export function useContactAliases(token: string | undefined): {
	aliases: ContactAliasMap;
	setAlias: (contactId: string, alias: string) => Promise<void>;
	removeAlias: (contactId: string) => Promise<void>;
} {
	const [current, setCurrent] = useState<Snapshot>(() =>
		snapshot.token === (token ?? "") ? snapshot : EMPTY,
	);
	useEffect(() => {
		if (token === undefined || token === "") {
			void clearNativeContactAliases();
			return;
		}
		const sync = (): void => {
			setCurrent(snapshot.token === token ? snapshot : EMPTY);
		};
		listeners.add(sync);
		sync();
		void loadToken(token);
		return () => {
			listeners.delete(sync);
		};
	}, [token]);

	const update = async (contactId: string, alias: string): Promise<void> => {
		if (token === undefined || token === "") return;
		const next = await saveContactAlias(token, contactId, alias);
		loadedToken = token;
		publish(token, next);
	};

	return {
		aliases: current.token === (token ?? "") ? current.aliases : {},
		setAlias: update,
		removeAlias: (contactId) => update(contactId, ""),
	};
}
