export interface MentionMember {
	id: string;
	username?: string;
	nick?: string;
	displayName?: string;
}

export interface MentionSegment {
	text: string;
	mentioned: boolean;
	userId?: string;
}

export interface ParsedMentions {
	mentionIds: string[];
	selfMentioned: boolean;
	segments: MentionSegment[];
}

const MENTION_RE = /@([A-Za-z0-9_.-]+)/g;

function memberHandleKey(value: string | undefined): string {
	return (value ?? "").trim().toLowerCase();
}

// parseMentions resolves @username / @nick tokens against chat members and
// returns both the unique member ids and highlighted segments. Display names
// with spaces are intentionally not matched: handles/nicknames are stable and
// unambiguous, while display names can change freely.
export function parseMentions(
	text: string,
	members: ReadonlyArray<MentionMember>,
	myId?: string,
): ParsedMentions {
	const byName = new Map<string, string>();
	for (const member of members) {
		for (const candidate of [
			member.username,
			member.nick,
			member.displayName,
		]) {
			const key = memberHandleKey(candidate);
			if (key !== "" && !byName.has(key)) byName.set(key, member.id);
		}
	}
	const segments: MentionSegment[] = [];
	const mentionIds: string[] = [];
	const seen = new Set<string>();
	let last = 0;
	for (const match of text.matchAll(MENTION_RE)) {
		const start = match.index ?? 0;
		const handle = match[1] ?? "";
		const userId = byName.get(handle.toLowerCase());
		if (userId === undefined) continue;
		if (start > last)
			segments.push({ text: text.slice(last, start), mentioned: false });
		segments.push({ text: match[0], mentioned: true, userId });
		last = start + match[0].length;
		if (!seen.has(userId)) {
			seen.add(userId);
			mentionIds.push(userId);
		}
	}
	if (last < text.length)
		segments.push({ text: text.slice(last), mentioned: false });
	if (segments.length === 0 && text !== "") {
		segments.push({ text, mentioned: false });
	}
	return {
		mentionIds,
		selfMentioned: myId !== undefined && mentionIds.includes(myId),
		segments,
	};
}

// highlightMentions splits plain text into segments for any @handle token;
// used for rendering where the member list is not available at that layer.
export function highlightMentions(text: string): MentionSegment[] {
	const segments: MentionSegment[] = [];
	let last = 0;
	for (const match of text.matchAll(MENTION_RE)) {
		const start = match.index ?? 0;
		if (start > last) {
			segments.push({ text: text.slice(last, start), mentioned: false });
		}
		segments.push({ text: match[0], mentioned: true });
		last = start + match[0].length;
	}
	if (last < text.length) {
		segments.push({ text: text.slice(last), mentioned: false });
	}
	return segments.length > 0 ? segments : [{ text, mentioned: false }];
}
