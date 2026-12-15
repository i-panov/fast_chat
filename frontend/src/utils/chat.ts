import { getCurrentLocale, default as i18n } from "../i18n.ts";
import type { Chat, Location, MemberInfo } from "../types/api.ts";

// memberDisplayName is the name shown for a person or a bot. A display name
// is optional on the wire: accounts that never set one fall back to the
// username, and an unresolved federated member (no local profile) keeps the
// member id in nick.
export function memberDisplayName(member: MemberInfo): string {
	const display = member.displayName?.trim();
	if (display !== undefined && display !== "") return display;

	const username = member.username?.trim();
	if (username !== undefined && username !== "") return username;

	return member.nick;
}

export function otherNick(members: MemberInfo[], myId: string): string {
	return members.find((m) => m.id !== myId)?.nick ?? i18n.t("chat.unknownUser");
}

function otherDisplayName(members: MemberInfo[], myId: string): string {
	const other = members.find((m) => m.id !== myId);

	return other === undefined
		? i18n.t("chat.unknownUser")
		: memberDisplayName(other);
}

export function chatTitle(chat: Chat, myId: string): string {
	if (chat.type === "self") {
		return i18n.t("chat.favorites");
	}
	if (chat.type === "channel") {
		return chat.name || i18n.t("chat.channelFallback");
	}
	if (chat.type === "group") {
		return chat.name || i18n.t("chat.groupFallback");
	}
	return otherDisplayName(chat.members, myId);
}

// privateChatRef is the part of the URL that identifies a direct chat: the
// username when it is known, the user id otherwise. The username goes without
// its display "@": the router percent-encodes path params, so keeping the sigil
// would turn /chat/root_bot into /chat/%40root_bot. Old links with the "@" are
// still understood by chatFromPath.
export function privateChatRef(chat: Chat, myId: string): string {
	const other = chat.members.find((m) => m.id !== myId);
	if (other?.username) return other.username;
	return other?.id ?? chat.id;
}

// chatPath is the canonical address of a chat: /favorite for the self chat,
// /group/<id> for a group, /channel/<id> for a channel and /chat/<user> for a
// direct one. Channels must never go through privateChatRef: that would turn
// them into a direct chat with one of their members.
export function chatPath(chat: Chat, myId: string): string {
	if (chat.type === "self") return "/favorite";
	if (chat.type === "group") {
		return `/group/${encodeURIComponent(chat.id)}`;
	}
	if (chat.type === "channel") {
		return `/channel/${encodeURIComponent(chat.id)}`;
	}
	return `/chat/${encodeURIComponent(privateChatRef(chat, myId))}`;
}

const GROUP_PATH_RE = /^\/group\/([^/]+)\/?$/;
const CHANNEL_PATH_RE = /^\/channel\/([^/]+)\/?$/;
const DIRECT_PATH_RE = /^\/chat\/([^/]+)\/?$/;
const LEADING_AT_RE = /^@/;

function decodeSegment(value: string): string {
	try {
		return decodeURIComponent(value);
	} catch {
		return value;
	}
}

// chatFromPath maps the current pathname back to a chat. It returns undefined
// for /chat and for a chat that has not been synced yet; the caller keeps the
// current selection in that case.
export function chatFromPath(
	pathname: string,
	chats: Chat[],
	myId: string,
): Chat | undefined {
	if (pathname === "/favorite") {
		return chats.find((chat) => chat.type === "self");
	}

	const group = GROUP_PATH_RE.exec(pathname);
	if (group) {
		const id = decodeSegment(group[1]);
		return chats.find((chat) => chat.type === "group" && chat.id === id);
	}

	const channel = CHANNEL_PATH_RE.exec(pathname);
	if (channel) {
		const id = decodeSegment(channel[1]);
		return chats.find((chat) => chat.type === "channel" && chat.id === id);
	}

	const direct = DIRECT_PATH_RE.exec(pathname);
	if (!direct) return;

	const ref = decodeSegment(direct[1]).replace(LEADING_AT_RE, "");
	if (ref === "") return;

	return chats.find((chat) => {
		if (chat.type !== "private") return false;
		const other = chat.members.find((m) => m.id !== myId);
		return other !== undefined && (other.id === ref || other.username === ref);
	});
}

export function formatDateLabel(isoStr: string, locale?: string): string {
	const d = new Date(isoStr);
	const today = new Date();
	const yesterday = new Date(today);
	yesterday.setDate(yesterday.getDate() - 1);

	const loc = locale ?? getCurrentLocale();
	const fmt: Intl.DateTimeFormatOptions = {
		day: "2-digit",
		month: "2-digit",
		year: "numeric",
	};
	const dStr = d.toLocaleDateString(loc, fmt);
	const todayStr = today.toLocaleDateString(loc, fmt);
	const yesterdayStr = yesterday.toLocaleDateString(loc, fmt);

	if (dStr === todayStr) return i18n.t("date.today");
	if (dStr === yesterdayStr) return i18n.t("date.yesterday");
	return dStr;
}

export function formatTime(isoStr: string, locale?: string): string {
	const d = new Date(isoStr);
	const loc = locale ?? getCurrentLocale();
	return d.toLocaleTimeString(loc, {
		hour: "2-digit",
		minute: "2-digit",
	});
}

function pad2(value: number): string {
	return String(value).padStart(2, "0");
}

function startOfDay(date: Date): number {
	return new Date(
		date.getFullYear(),
		date.getMonth(),
		date.getDate(),
	).getTime();
}

const DAY_MS = 24 * 60 * 60 * 1000;

// formatChatTime is the compact timestamp of a chat row. Today is the clock
// time, yesterday is a word, the last week is a weekday and older dates are
// numeric. The year appears only when it differs from the current one.
export function formatChatTime(
	isoStr: string,
	locale?: string,
	now: Date = new Date(),
): string {
	const date = new Date(isoStr);
	if (Number.isNaN(date.getTime())) return isoStr;

	const loc = locale ?? getCurrentLocale();
	const dayDiff = Math.round((startOfDay(now) - startOfDay(date)) / DAY_MS);

	if (dayDiff === 0) {
		// The clock follows the interface locale, like formatTime: a hard-coded
		// 24h clock would show "09:05" next to a feed timestamp "9:05 AM".
		return new Intl.DateTimeFormat(loc, {
			hour: "2-digit",
			minute: "2-digit",
		}).format(date);
	}
	if (dayDiff === 1) {
		return i18n.t("chat.yesterday", { lng: loc });
	}
	if (dayDiff > 1 && dayDiff <= 6) {
		return new Intl.DateTimeFormat(loc, { weekday: "short" }).format(date);
	}
	// Future timestamps (clock skew) fall through to the date branch instead
	// of pretending they happened today.

	const day = `${pad2(date.getDate())}.${pad2(date.getMonth() + 1)}`;
	return date.getFullYear() === now.getFullYear()
		? day
		: `${day}.${date.getFullYear()}`;
}

const LAST_SEEN_RECENT_MS = 60 * 60 * 1000;

// formatLastSeen is deliberately coarse. The header only answers "is the
// peer around", and an exact clock time would broadcast activity the chat
// does not need. The first bucket is elapsed time, not a calendar day: 25
// minutes after midnight must read "recently", not "yesterday". A future
// timestamp is clock skew and gets the same benefit of the doubt. An invalid
// timestamp yields an empty string, rendered as plain "offline".
export function formatLastSeen(isoStr: string, now: Date = new Date()): string {
	const date = new Date(isoStr);
	if (Number.isNaN(date.getTime())) return "";

	if (now.getTime() - date.getTime() < LAST_SEEN_RECENT_MS) {
		return i18n.t("chat.lastSeen.recent");
	}

	const dayDiff = Math.round((startOfDay(now) - startOfDay(date)) / DAY_MS);
	if (dayDiff <= 0) return i18n.t("chat.lastSeen.today");
	if (dayDiff === 1) return i18n.t("chat.lastSeen.yesterday");
	if (dayDiff < 7) return i18n.t("chat.lastSeen.days");

	return i18n.t("chat.lastSeen.longAgo");
}

export function memberStatus(
	member: Pick<MemberInfo, "online" | "lastSeenAt">,
	now: Date = new Date(),
): string {
	if (member.online === true) return i18n.t("chat.status.online");
	if (member.lastSeenAt !== undefined) {
		const label = formatLastSeen(member.lastSeenAt, now);
		if (label !== "") return label;
	}

	return i18n.t("chat.status.offline");
}

function timeOf(value: string | undefined): number {
	if (value === undefined) return 0;
	const parsed = Date.parse(value);
	return Number.isNaN(parsed) ? 0 : parsed;
}

// compareChats orders the list the way a messenger does: pinned chats first
// (the most recently pinned on top), then by the last activity of the chat.
// The self chat gets no special place: it is pinned or sorted like any other.
export function compareChats(a: Chat, b: Chat): number {
	const aPinnedAt = timeOf(a.pinnedAt ?? undefined);
	const bPinnedAt = timeOf(b.pinnedAt ?? undefined);
	const aPinned = aPinnedAt > 0;
	const bPinned = bPinnedAt > 0;

	if (aPinned !== bPinned) return aPinned ? -1 : 1;
	if (aPinned && bPinned && aPinnedAt !== bPinnedAt) {
		return bPinnedAt - aPinnedAt;
	}

	const aActivity = timeOf(a.lastMessage?.createdAt ?? a.createdAt);
	const bActivity = timeOf(b.lastMessage?.createdAt ?? b.createdAt);
	if (aActivity !== bActivity) return bActivity - aActivity;

	return a.id.localeCompare(b.id);
}

// formatDateTime is for timestamps that show both parts (sessions, admin
// audit). It follows the interface language, not the OS locale.
export function formatDateTime(isoStr: string, locale?: string): string {
	const d = new Date(isoStr);
	if (Number.isNaN(d.getTime())) return isoStr;
	return d.toLocaleString(locale ?? getCurrentLocale());
}

export function extractCodeText(children: unknown): string {
	if (children === null || children === undefined) return "";
	if (typeof children === "string") return children;
	if (typeof children === "number" || typeof children === "boolean") {
		return String(children);
	}
	if (Array.isArray(children)) return children.map(extractCodeText).join("");
	if (typeof children === "object") {
		const withProps = children as { props?: { children?: unknown } };
		if (withProps.props !== undefined && "children" in withProps.props) {
			return extractCodeText(withProps.props.children);
		}
		if ("children" in children) {
			return extractCodeText((children as { children?: unknown }).children);
		}
	}
	return "";
}

export function isValidLocation(loc: unknown): loc is Location {
	if (typeof loc !== "object" || loc === null) return false;
	const { lat, lng } = loc as { lat: unknown; lng: unknown };
	return (
		typeof lat === "number" &&
		typeof lng === "number" &&
		Number.isFinite(lat) &&
		Number.isFinite(lng) &&
		lat >= -90 &&
		lat <= 90 &&
		lng >= -180 &&
		lng <= 180
	);
}

export function formatCoords(loc: Location): string {
	if (!isValidLocation(loc)) return "—";
	const lat = loc.lat.toFixed(6);
	const lng = loc.lng.toFixed(6);
	return `${lat}, ${lng}`;
}

export function openStreetMapURL(loc: Location): string {
	if (!isValidLocation(loc)) return "#";
	return `https://www.openstreetmap.org/?mlat=${loc.lat}&mlon=${loc.lng}#map=17/${loc.lat}/${loc.lng}`;
}
