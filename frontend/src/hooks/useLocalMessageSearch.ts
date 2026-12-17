import {
	type MessageSearchResult,
	searchLocalMessages,
} from "@fastchat/shared/search/localMessages";
import { useEffect, useState } from "react";
import { getActiveAccountKey } from "../db/init.ts";
import { onLocalLockChanged } from "../e2ee/localLock.ts";
import { chatTitle } from "../utils/chat.ts";
import { useLocalLockRevision } from "./useLocalLockRevision.ts";

const MIN_QUERY = 2;

interface ResultsSnapshot {
	// Results belong to the account they were decrypted for. A snapshot of
	// another account (or of a session that has ended since) is never shown:
	// the local search reads plaintext from the whole account database.
	userId: string | undefined;
	results: MessageSearchResult[];
}

const EMPTY_SNAPSHOT: ResultsSnapshot = { userId: undefined, results: [] };

export function useLocalMessageSearch(userId: string | undefined) {
	const [query, setQuery] = useState("");
	const [snapshot, setSnapshot] = useState<ResultsSnapshot>(EMPTY_SNAPSHOT);
	const [loading, setLoading] = useState(false);
	const lockRevision = useLocalLockRevision();

	useEffect(() => onLocalLockChanged(() => setSnapshot(EMPTY_SNAPSHOT)), []);

	useEffect(() => {
		// Re-run and drop results when the local lock changes.
		void lockRevision;
		const trimmed = query.trim().toLowerCase();
		// The active account is the only database this search may read: after
		// a switch the prop and the database key disagree for a moment.
		const accountKey = getActiveAccountKey();
		const forActiveAccount =
			userId !== undefined && accountKey !== null && accountKey === userId;
		if (
			trimmed.length < MIN_QUERY ||
			userId === undefined ||
			!forActiveAccount
		) {
			setSnapshot(EMPTY_SNAPSHOT);
			setLoading(false);
			return;
		}

		const ownerId = userId;
		let cancelled = false;
		setLoading(true);
		const timer = setTimeout(() => {
			void (async () => {
				try {
					const outcome = await searchLocalMessages(ownerId, query, {
						titleFor: (chat, ownerIdValue) => chatTitle(chat, ownerIdValue),
						isCancelled: () => cancelled,
						minQuery: MIN_QUERY,
						maxResults: 50,
					});
					if (cancelled) return;
					if (outcome.status === "ok") {
						setSnapshot({ userId: ownerId, results: outcome.results });
					} else if (outcome.status === "locked") {
						setLoading(false);
					} else if (outcome.status === "skipped") {
						setSnapshot(EMPTY_SNAPSHOT);
						setLoading(false);
					}
				} catch {
					if (!cancelled) setSnapshot(EMPTY_SNAPSHOT);
				} finally {
					if (!cancelled) setLoading(false);
				}
			})();
		}, 250);

		return () => {
			cancelled = true;
			clearTimeout(timer);
		};
	}, [query, userId, lockRevision]);

	// A snapshot of another account is not shown even before the new search
	// finishes: the previous account's plaintext must not survive the switch.
	const results = snapshot.userId === userId ? snapshot.results : [];

	return { query, setQuery, results, loading };
}
